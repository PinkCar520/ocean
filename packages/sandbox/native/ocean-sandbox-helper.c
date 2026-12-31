/*
 * Ocean sandbox helper (Linux backend).
 *
 * Replaces the former @anthropic-ai/sandbox-runtime (bubblewrap) boundary,
 * which cannot start on Ubuntu 24.04 because AppArmor restricts
 * unprivileged user namespaces. This helper needs no user namespace, no
 * AppArmor profile and no privileges:
 *
 *   - Landlock (kernel >= 5.13) is the outer boundary: the whole
 *     filesystem is read/execute-only, only --rw roots are writable.
 *   - Landlock is allowlist-only and cannot carve denyRead/denyWrite
 *     holes inside a writable root, so a seccomp user-notification
 *     supervisor (the parent process) additionally checks path-based
 *     syscalls against the deny lists and answers EACCES for matches.
 *   - Network: without --proxy-port, inet socket creation is denied by
 *     seccomp. With --proxy-port, Landlock (ABI >= 4) restricts TCP
 *     connect to that single port and denies TCP bind, forcing traffic
 *     through the host-side domain-allowlist proxy. On older kernels
 *     proxy mode fails closed instead of running unfiltered.
 *   - Dangerous syscalls (mount, ptrace, io_uring, namespace creation,
 *     module loading, ...) are denied by seccomp. io_uring is blocked
 *     because it would bypass the path checks above.
 *
 * Any setup failure exits non-zero before exec: never run unsandboxed.
 *
 * Usage:
 *   ocean-sandbox-helper --probe
 *   ocean-sandbox-helper [--rw PATH]... [--deny-read PATH]...
 *                        [--deny-write PATH]... [--proxy-port N]
 *                        -- COMMAND [ARG]...
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>

#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <linux/un.h>

/* Landlock ABI bits that may be missing from older headers. */
#ifndef LANDLOCK_ACCESS_FS_REFER
#define LANDLOCK_ACCESS_FS_REFER (1ULL << 13)
#endif
#ifndef LANDLOCK_ACCESS_FS_TRUNCATE
#define LANDLOCK_ACCESS_FS_TRUNCATE (1ULL << 14)
#endif
#ifndef LANDLOCK_ACCESS_NET_BIND_TCP
#define LANDLOCK_ACCESS_NET_BIND_TCP (1ULL << 0)
#endif
#ifndef LANDLOCK_ACCESS_NET_CONNECT_TCP
#define LANDLOCK_ACCESS_NET_CONNECT_TCP (1ULL << 1)
#endif
#ifndef LANDLOCK_RULE_NET_PORT
#define LANDLOCK_RULE_NET_PORT 2
#endif
#ifndef LANDLOCK_CREATE_RULESET_VERSION
#define LANDLOCK_CREATE_RULESET_VERSION (1U << 0)
#endif

#ifndef __NR_landlock_create_ruleset
# if defined(__x86_64__)
#  define __NR_landlock_create_ruleset 444
#  define __NR_landlock_add_rule 445
#  define __NR_landlock_restrict_self 446
# elif defined(__aarch64__)
#  define __NR_landlock_create_ruleset 444
#  define __NR_landlock_add_rule 445
#  define __NR_landlock_restrict_self 446
# endif
#endif

#define MAX_PATHS 512
#define EXIT_SANDBOX_ERROR 126

static const char *rw_paths[MAX_PATHS];
static size_t rw_count;
static const char *deny_read[MAX_PATHS];
static size_t deny_read_count;
static const char *deny_write[MAX_PATHS];
static size_t deny_write_count;
static const char *allow_files[MAX_PATHS];
static size_t allow_files_count;
static const char *allow_create_dirs[MAX_PATHS];
static size_t allow_create_dirs_count;
static int proxy_port; /* 0 = no network */

static void die(const char *what) {
  fprintf(stderr, "ocean-sandbox: %s: %s\n", what, strerror(errno));
  _exit(EXIT_SANDBOX_ERROR);
}

static int landlock_abi(void) {
  int abi = (int)syscall(__NR_landlock_create_ruleset, NULL, 0,
                         LANDLOCK_CREATE_RULESET_VERSION);
  return abi;
}

/* ------------------------------------------------------------------ */
/* Landlock                                                            */
/* ------------------------------------------------------------------ */

static uint64_t fs_all(int abi) {
  uint64_t all = LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_WRITE_FILE |
                 LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR |
                 LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_REMOVE_FILE |
                 LANDLOCK_ACCESS_FS_MAKE_CHAR | LANDLOCK_ACCESS_FS_MAKE_DIR |
                 LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_MAKE_SOCK |
                 LANDLOCK_ACCESS_FS_MAKE_FIFO | LANDLOCK_ACCESS_FS_MAKE_BLOCK |
                 LANDLOCK_ACCESS_FS_MAKE_SYM;
  if (abi >= 2) all |= LANDLOCK_ACCESS_FS_REFER;
  if (abi >= 3) all |= LANDLOCK_ACCESS_FS_TRUNCATE;
  return all;
}

static void add_path_rule(int ruleset, const char *path, uint64_t access,
                          bool required) {
  int fd = open(path, O_PATH | O_CLOEXEC);
  if (fd < 0) {
    if (required) die(path);
    return;
  }
  struct landlock_path_beneath_attr attr = {
      .allowed_access = access,
      .parent_fd = fd,
  };
  if (syscall(__NR_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH,
              &attr, 0) != 0)
    die("landlock_add_rule");
  close(fd);
}

static void apply_landlock(int abi) {
  uint64_t all = fs_all(abi);
  uint64_t read_exec = LANDLOCK_ACCESS_FS_EXECUTE |
                       LANDLOCK_ACCESS_FS_READ_FILE |
                       LANDLOCK_ACCESS_FS_READ_DIR;
  struct landlock_ruleset_attr attr = {.handled_access_fs = all};
  if (proxy_port > 0) {
    if (abi < 4) {
      fprintf(stderr,
              "ocean-sandbox: network allowlist requires Landlock ABI >= 4 "
              "(kernel >= 6.7), found ABI %d; refusing to run unfiltered\n",
              abi);
      _exit(EXIT_SANDBOX_ERROR);
    }
    attr.handled_access_net = LANDLOCK_ACCESS_NET_BIND_TCP |
                              LANDLOCK_ACCESS_NET_CONNECT_TCP;
  }
  int ruleset = (int)syscall(__NR_landlock_create_ruleset, &attr,
                             sizeof(attr), 0);
  if (ruleset < 0) die("landlock_create_ruleset");

  /* Outer boundary: read/execute everywhere, write only in --rw roots.
   * Deny holes inside those roots are enforced by the supervisor. */
  add_path_rule(ruleset, "/", read_exec, true);
  for (size_t i = 0; i < rw_count; i++)
    add_path_rule(ruleset, rw_paths[i], all, true);
  /* Character devices tools legitimately write to. Granting all of /dev
   * would also make /dev/shm writable, so grant devices individually. */
  static const char *devices[] = {"/dev/null", "/dev/zero", "/dev/full",
                                  "/dev/tty",  "/dev/ptmx", "/dev/urandom",
                                  "/dev/random"};
  for (size_t i = 0; i < sizeof(devices) / sizeof(devices[0]); i++)
    add_path_rule(ruleset, devices[i],
                  LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_WRITE_FILE,
                  false);
  add_path_rule(ruleset, "/dev/pts",
                LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_WRITE_FILE |
                    LANDLOCK_ACCESS_FS_READ_DIR,
                false);

  if (proxy_port > 0) {
    struct landlock_net_port_attr port_attr = {
        .allowed_access = LANDLOCK_ACCESS_NET_CONNECT_TCP,
        .port = (uint64_t)proxy_port,
    };
    if (syscall(__NR_landlock_add_rule, ruleset, LANDLOCK_RULE_NET_PORT,
                &port_attr, 0) != 0)
      die("landlock_add_rule(net_port)");
    /* No BIND_TCP rule: binding TCP ports is denied (allowLocalBinding
     * is always false in Ocean's sandbox policy). */
  }

  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) die("no_new_privs");
  if (syscall(__NR_landlock_restrict_self, ruleset, 0) != 0)
    die("landlock_restrict_self");
  close(ruleset);
}

/* ------------------------------------------------------------------ */
/* Seccomp filter (child)                                              */
/* ------------------------------------------------------------------ */

/* Syscalls the supervisor must inspect because they take a path. */
static const int notify_syscalls[] = {
#ifdef __NR_open
    __NR_open,
#endif
    __NR_openat,
#ifdef __NR_openat2
    __NR_openat2,
#endif
#ifdef __NR_creat
    __NR_creat,
#endif
    __NR_truncate,
#ifdef __NR_unlink
    __NR_unlink,
#endif
    __NR_unlinkat,
#ifdef __NR_rename
    __NR_rename,
#endif
    __NR_renameat,
#ifdef __NR_renameat2
    __NR_renameat2,
#endif
#ifdef __NR_mkdir
    __NR_mkdir,
#endif
    __NR_mkdirat,
#ifdef __NR_rmdir
    __NR_rmdir,
#endif
#ifdef __NR_link
    __NR_link,
#endif
    __NR_linkat,
#ifdef __NR_symlink
    __NR_symlink,
#endif
    __NR_symlinkat,
#ifdef __NR_chmod
    __NR_chmod,
#endif
    __NR_fchmodat,
#ifdef __NR_fchmodat2
    __NR_fchmodat2,
#endif
#ifdef __NR_chown
    __NR_chown,
#endif
#ifdef __NR_lchown
    __NR_lchown,
#endif
    __NR_fchownat,
    __NR_utimensat,
#ifdef __NR_utime
    __NR_utime,
#endif
#ifdef __NR_utimes
    __NR_utimes,
#endif
#ifdef __NR_mknod
    __NR_mknod,
#endif
    __NR_mknodat,
    __NR_connect,
    __NR_bind,
};

/* Syscalls denied outright: privilege, namespace, kernel and
 * supervisor-bypass surface. */
static const int deny_syscalls[] = {
    __NR_mount,        __NR_umount2,      __NR_pivot_root,
    __NR_chroot,       __NR_ptrace,       __NR_process_vm_readv,
    __NR_process_vm_writev, __NR_kexec_load, __NR_init_module,
    __NR_finit_module, __NR_delete_module, __NR_bpf,
    __NR_perf_event_open, __NR_keyctl,    __NR_add_key,
    __NR_request_key,  __NR_unshare,      __NR_setns,
#ifdef __NR_clone3
    __NR_clone3, /* flags are behind a pointer; glibc falls back to clone */
#endif
#ifdef __NR_io_uring_setup
    __NR_io_uring_setup, __NR_io_uring_enter, __NR_io_uring_register,
#endif
    __NR_open_by_handle_at, __NR_name_to_handle_at,
    __NR_swapon,       __NR_swapoff,      __NR_reboot,
    __NR_sethostname,  __NR_setdomainname, __NR_create_module,
    __NR_get_kernel_syms, __NR_query_module, __NR_nfsservctl,
    __NR_acct,         __NR_settimeofday, __NR_clock_settime,
    __NR_adjtimex,     __NR_clock_adjtime,
#ifdef __NR_fanotify_init
    __NR_fanotify_init,
#endif
#ifdef __NR_open_tree
    __NR_open_tree,    __NR_move_mount,   __NR_fsopen,
    __NR_fsconfig,     __NR_fsmount,      __NR_fspick,
#endif
#ifdef __NR_landlock_create_ruleset
    /* The payload must not stack its own ruleset to confuse auditing;
     * stacking could only restrict further, but keep the boundary
     * single-owner. */
    __NR_landlock_create_ruleset, __NR_landlock_add_rule,
    __NR_landlock_restrict_self,
#endif
};

#if defined(__x86_64__)
#define AUDIT_ARCH_CURRENT AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define AUDIT_ARCH_CURRENT AUDIT_ARCH_AARCH64
#else
#error "ocean-sandbox-helper supports x86_64 and aarch64 only"
#endif

#undef BPF_STMT
#undef BPF_JUMP
#define BPF_STMT(code, k) {(unsigned short)(code), 0, 0, (unsigned int)(k)}
#define BPF_JUMP(code, k, jt, jf)                                              \
  {(unsigned short)(code), (unsigned char)(jt), (unsigned char)(jf),           \
   (unsigned int)(k)}

/* Installs the filter and returns the user-notification listener fd. */
static int install_seccomp(void) {
  /* Program layout:
   *   validate arch, load nr
   *   socket(): domain/type checks (inline, no notify)
   *   clone(): reject namespace flags in arg0
   *   notify list -> USER_NOTIF
   *   deny list -> EPERM
   *   default ALLOW
   */
  struct sock_filter prog[1024];
  size_t n = 0;
#define EMIT(...) prog[n++] = (struct sock_filter)BPF_STMT(__VA_ARGS__)
#define EMITJ(...) prog[n++] = (struct sock_filter)BPF_JUMP(__VA_ARGS__)

  EMIT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch));
  EMITJ(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_CURRENT, 1, 0);
  EMIT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS);
  EMIT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr));

  /* socket(domain, type, protocol) */
  size_t socket_check = n;
  EMITJ(BPF_JMP | BPF_JEQ | BPF_K, __NR_socket, 0, 0); /* patched below */
  {
    /* arg0 = domain */
    EMIT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0]));
    if (proxy_port > 0) {
      /* AF_UNIX / AF_INET / AF_INET6 allowed; stream type only, so no
       * UDP/DNS bypass around the proxy. */
      EMITJ(BPF_JMP | BPF_JEQ | BPF_K, AF_UNIX, 6, 0);
      EMITJ(BPF_JMP | BPF_JEQ | BPF_K, AF_INET, 0, 1);
      EMITJ(BPF_JMP | BPF_JEQ | BPF_K, AF_INET6, 0, 3);
      EMIT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[1]));
      EMIT(BPF_ALU | BPF_AND | BPF_K, 0xf); /* SOCK_TYPE_MASK */
      EMITJ(BPF_JMP | BPF_JEQ | BPF_K, SOCK_STREAM, 1, 0);
      EMIT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM);
      EMIT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW);
    } else {
      /* Only AF_UNIX (local IPC inside the sandbox) is allowed. */
      EMITJ(BPF_JMP | BPF_JEQ | BPF_K, AF_UNIX, 1, 0);
      EMIT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM);
      EMIT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW);
    }
    /* reload nr for the checks below */
    EMIT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr));
  }
  prog[socket_check].jt = 1;
  prog[socket_check].jf = (unsigned char)(n - socket_check - 1);

  /* clone(flags, ...): reject any CLONE_NEW* namespace flag. */
  size_t clone_check = n;
  EMITJ(BPF_JMP | BPF_JEQ | BPF_K, __NR_clone, 0, 0); /* patched below */
  {
    EMIT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0]));
    EMIT(BPF_ALU | BPF_AND | BPF_K,
         0x00020000 /* CLONE_NEWNS */ | 0x02000000 /* CLONE_NEWCGROUP */ |
             0x04000000 /* CLONE_NEWUTS */ | 0x08000000 /* CLONE_NEWIPC */ |
             0x10000000 /* CLONE_NEWUSER */ | 0x20000000 /* CLONE_NEWPID */ |
             0x40000000 /* CLONE_NEWNET */ | 0x00000080 /* CLONE_NEWTIME */);
    EMITJ(BPF_JMP | BPF_JEQ | BPF_K, 0, 1, 0);
    EMIT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM);
    EMIT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW);
  }
  prog[clone_check].jt = 1;
  prog[clone_check].jf = (unsigned char)(n - clone_check - 1);

  for (size_t i = 0; i < sizeof(notify_syscalls) / sizeof(int); i++) {
    EMITJ(BPF_JMP | BPF_JEQ | BPF_K, (unsigned int)notify_syscalls[i], 0, 1);
    EMIT(BPF_RET | BPF_K, SECCOMP_RET_USER_NOTIF);
  }
  for (size_t i = 0; i < sizeof(deny_syscalls) / sizeof(int); i++) {
    EMITJ(BPF_JMP | BPF_JEQ | BPF_K, (unsigned int)deny_syscalls[i], 0, 1);
    EMIT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM);
  }
  EMIT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW);
#undef EMIT
#undef EMITJ

  struct sock_fprog fprog = {.len = (unsigned short)n, .filter = prog};
  int listener = (int)syscall(__NR_seccomp, SECCOMP_SET_MODE_FILTER,
                              SECCOMP_FILTER_FLAG_NEW_LISTENER, &fprog);
  if (listener < 0) die("seccomp");
  return listener;
}

/* ------------------------------------------------------------------ */
/* Supervisor (parent)                                                 */
/* ------------------------------------------------------------------ */

static bool path_is_under(const char *path, const char *root) {
  size_t len = strlen(root);
  if (strncmp(path, root, len) != 0) return false;
  return path[len] == '\0' || path[len] == '/' || len == 1;
}

static bool under_any(const char *path, const char **roots, size_t count) {
  for (size_t i = 0; i < count; i++)
    if (path_is_under(path, roots[i])) return true;
  return false;
}

/* Lexically normalize an absolute path in place (resolve . and ..). */
static void normalize(char *path) {
  char out[PATH_MAX];
  size_t olen = 0;
  out[0] = '\0';
  char *save = NULL;
  for (char *tok = strtok_r(path, "/", &save); tok;
       tok = strtok_r(NULL, "/", &save)) {
    if (strcmp(tok, ".") == 0) continue;
    if (strcmp(tok, "..") == 0) {
      while (olen > 0 && out[olen - 1] != '/') olen--;
      if (olen > 0) olen--; /* drop the slash too */
      out[olen] = '\0';
      continue;
    }
    size_t tlen = strlen(tok);
    if (olen + 1 + tlen >= sizeof(out)) break;
    out[olen++] = '/';
    memcpy(out + olen, tok, tlen);
    olen += tlen;
    out[olen] = '\0';
  }
  if (olen == 0) strcpy(out, "/");
  strcpy(path, out);
}

/* Canonical form: realpath of the longest existing prefix plus the
 * remaining suffix, so symlinks in existing components are resolved. */
static void canonicalize(const char *in, char *out, size_t out_size) {
  char work[PATH_MAX];
  snprintf(work, sizeof(work), "%s", in);
  char suffix[PATH_MAX] = "";
  while (true) {
    char resolved[PATH_MAX];
    if (realpath(work, resolved) != NULL) {
      snprintf(out, out_size, "%s%s", resolved, suffix);
      if (strcmp(resolved, "/") == 0 && suffix[0] == '/')
        memmove(out, out + 1, strlen(out));
      return;
    }
    char *slash = strrchr(work, '/');
    if (!slash || slash == work) {
      snprintf(out, out_size, "%s", in);
      return;
    }
    char tail[PATH_MAX];
    snprintf(tail, sizeof(tail), "%s%s", slash, suffix);
    snprintf(suffix, sizeof(suffix), "%s", tail);
    *slash = '\0';
  }
}

static bool read_child_string(pid_t pid, uint64_t addr, char *out,
                              size_t out_size) {
  if (addr == 0) return false;
  struct iovec local = {.iov_base = out, .iov_len = out_size - 1};
  struct iovec remote = {.iov_base = (void *)(uintptr_t)addr,
                         .iov_len = out_size - 1};
  ssize_t got = process_vm_readv(pid, &local, 1, &remote, 1, 0);
  if (got <= 0) return false;
  out[got] = '\0';
  /* Must be NUL-terminated within the window; an unterminated path is
   * longer than PATH_MAX and the kernel would reject it anyway. */
  return memchr(out, '\0', (size_t)got) != NULL;
}

static bool read_child_bytes(pid_t pid, uint64_t addr, void *out, size_t len) {
  struct iovec local = {.iov_base = out, .iov_len = len};
  struct iovec remote = {.iov_base = (void *)(uintptr_t)addr, .iov_len = len};
  return process_vm_readv(pid, &local, 1, &remote, 1, 0) == (ssize_t)len;
}

/* Resolve a (dirfd, path) pair from the child to an absolute lexical
 * path. Returns false when it cannot be determined (caller denies). */
static bool resolve_child_path(pid_t pid, int dirfd, const char *path,
                               char *out, size_t out_size) {
  if (path[0] == '/') {
    snprintf(out, out_size, "%s", path);
  } else {
    char base[PATH_MAX];
    char link[64];
    if (dirfd == AT_FDCWD)
      snprintf(link, sizeof(link), "/proc/%d/cwd", pid);
    else
      snprintf(link, sizeof(link), "/proc/%d/fd/%d", pid, dirfd);
    ssize_t len = readlink(link, base, sizeof(base) - 1);
    if (len < 0) return false;
    base[len] = '\0';
    /* A deleted directory shows up with a " (deleted)" suffix; paths
     * under it cannot be matched reliably, so deny. */
    if (strstr(base, " (deleted)") != NULL) return false;
    if (snprintf(out, out_size, "%s/%s", base, path) >= (int)out_size)
      return false;
  }
  normalize(out);
  return true;
}

enum access_kind { ACCESS_READ, ACCESS_WRITE, ACCESS_MUTATE };

/* True when the resolved path must be denied for this access kind. */
static bool exact_match(const char *path, const char *list[],
                        size_t count) {
  for (size_t i = 0; i < count; i++)
    if (strcmp(path, list[i]) == 0) return true;
  return false;
}

static bool path_denied(const char *lexical, enum access_kind kind) {
  char canonical[PATH_MAX];
  canonicalize(lexical, canonical, sizeof(canonical));
  const char *forms[2] = {lexical, canonical};
  /* Exact exempt files carve out of the directory denies. */
  for (int i = 0; i < 2; i++)
    if (exact_match(forms[i], allow_files, allow_files_count))
      return false;
  for (int i = 0; i < 2; i++) {
    if (under_any(forms[i], deny_read, deny_read_count)) return true;
    if (kind != ACCESS_READ &&
        under_any(forms[i], deny_write, deny_write_count))
      return true;
  }
  return false;
}

struct path_arg {
  int dirfd_arg; /* index of dirfd arg, or -1 for cwd-relative */
  int path_arg;  /* index of path pointer arg */
};

/* Decide one notification. Returns 0 to allow (CONTINUE), else errno. */
static int decide(pid_t pid, const struct seccomp_data *data) {
  int nr = data->nr;
  const __u64 *args = data->args;

  if (nr == __NR_connect || nr == __NR_bind) {
    /* Inspect the sockaddr: inet is governed by Landlock/seccomp socket
     * rules; unix sockets may only point inside a writable root, so the
     * payload cannot reach host services (docker.sock, ssh-agent, ...).
     * Abstract sockets are denied for the same reason. */
    struct sockaddr_un addr;
    socklen_t len = (socklen_t)args[2];
    if (len < sizeof(sa_family_t) || len > sizeof(addr)) return EACCES;
    memset(&addr, 0, sizeof(addr));
    if (!read_child_bytes(pid, args[1], &addr, len)) return EACCES;
    if (addr.sun_family != AF_UNIX) return 0;
    size_t path_len = len - offsetof(struct sockaddr_un, sun_path);
    if (path_len == 0 || addr.sun_path[0] == '\0') return EACCES;
    char path[PATH_MAX];
    size_t copy = path_len < sizeof(path) - 1 ? path_len : sizeof(path) - 1;
    memcpy(path, addr.sun_path, copy);
    path[copy] = '\0';
    char lexical[PATH_MAX];
    if (!resolve_child_path(pid, AT_FDCWD, path, lexical, sizeof(lexical)))
      return EACCES;
    char canonical[PATH_MAX];
    canonicalize(lexical, canonical, sizeof(canonical));
    if (path_denied(lexical, ACCESS_WRITE)) return EACCES;
    if (!under_any(lexical, rw_paths, rw_count) &&
        !under_any(canonical, rw_paths, rw_count))
      return EACCES;
    return 0;
  }

  /* open-family: flags decide read vs write. */
  if (nr == __NR_openat
#ifdef __NR_open
      || nr == __NR_open
#endif
#ifdef __NR_creat
      || nr == __NR_creat
#endif
#ifdef __NR_openat2
      || nr == __NR_openat2
#endif
  ) {
    int dirfd = AT_FDCWD;
    int path_index = 0;
    uint64_t flags;
    if (nr == __NR_openat) {
      dirfd = (int)args[0];
      path_index = 1;
      flags = args[2];
#ifdef __NR_openat2
    } else if (nr == __NR_openat2) {
      dirfd = (int)args[0];
      path_index = 1;
      struct {
        uint64_t flags;
        uint64_t mode;
        uint64_t resolve;
      } how;
      if (!read_child_bytes(pid, args[2], &how, sizeof(how))) return EACCES;
      flags = how.flags;
#endif
#ifdef __NR_creat
    } else if (nr == __NR_creat) {
      flags = O_WRONLY | O_CREAT | O_TRUNC;
#endif
    } else {
      flags = args[1];
    }
    char raw[PATH_MAX];
    if (!read_child_string(pid, args[path_index], raw, sizeof(raw)))
      return EACCES;
    char lexical[PATH_MAX];
    if (!resolve_child_path(pid, dirfd, raw, lexical, sizeof(lexical)))
      return EACCES;
    bool write = (flags & O_ACCMODE) != O_RDONLY ||
                 (flags & (O_CREAT | O_TRUNC)) != 0;
    return path_denied(lexical, write ? ACCESS_WRITE : ACCESS_READ) ? EACCES
                                                                     : 0;
  }

  /* Two-path mutations: rename/link check both ends. */
  struct path_arg two[2];
  int two_count = 0;
  if (nr == __NR_renameat
#ifdef __NR_renameat2
      || nr == __NR_renameat2
#endif
      || nr == __NR_linkat) {
    two[0] = (struct path_arg){0, 1};
    two[1] = (struct path_arg){2, 3};
    two_count = 2;
#ifdef __NR_rename
  } else if (nr == __NR_rename
#ifdef __NR_link
             || nr == __NR_link
#endif
  ) {
    two[0] = (struct path_arg){-1, 0};
    two[1] = (struct path_arg){-1, 1};
    two_count = 2;
#endif
  }
  if (two_count == 2) {
    for (int i = 0; i < 2; i++) {
      char raw[PATH_MAX];
      if (!read_child_string(pid, args[two[i].path_arg], raw, sizeof(raw)))
        return EACCES;
      char lexical[PATH_MAX];
      int dirfd = two[i].dirfd_arg >= 0 ? (int)args[two[i].dirfd_arg]
                                        : AT_FDCWD;
      if (!resolve_child_path(pid, dirfd, raw, lexical, sizeof(lexical)))
        return EACCES;
      if (path_denied(lexical, ACCESS_MUTATE)) return EACCES;
    }
    return 0;
  }

  /* Single-path mutations. symlink's target string is not a path the
   * kernel resolves; only the link location (arg 1 / dirfd+arg2) is. */
  struct path_arg one = {-1, 0};
  if (nr == __NR_unlinkat || nr == __NR_mkdirat || nr == __NR_mknodat ||
      nr == __NR_fchmodat || nr == __NR_fchownat
#ifdef __NR_fchmodat2
      || nr == __NR_fchmodat2
#endif
  ) {
    one = (struct path_arg){0, 1};
  } else if (nr == __NR_symlinkat) {
    one = (struct path_arg){1, 2};
  } else if (nr == __NR_utimensat) {
    one = (struct path_arg){0, 1};
    if (args[1] == 0) return 0; /* operates on dirfd itself */
  }
#ifdef __NR_symlink
  else if (nr == __NR_symlink) {
    one = (struct path_arg){-1, 1};
  }
#endif
  char raw[PATH_MAX];
  if (!read_child_string(pid, args[one.path_arg], raw, sizeof(raw)))
    return EACCES;
  char lexical[PATH_MAX];
  int dirfd = one.dirfd_arg >= 0 ? (int)args[one.dirfd_arg] : AT_FDCWD;
  if (!resolve_child_path(pid, dirfd, raw, lexical, sizeof(lexical)))
    return EACCES;
  /* Creating an exempt file's parent directory is allowed; renaming
   * or removing that directory is not. */
  bool is_mkdir = nr == __NR_mkdirat;
#ifdef __NR_mkdir
  is_mkdir = is_mkdir || nr == __NR_mkdir;
#endif
  if (is_mkdir) {
    char canonical[PATH_MAX];
    canonicalize(lexical, canonical, sizeof(canonical));
    if (exact_match(lexical, allow_create_dirs, allow_create_dirs_count) ||
        exact_match(canonical, allow_create_dirs, allow_create_dirs_count))
      return 0;
  }
  return path_denied(lexical, ACCESS_MUTATE) ? EACCES : 0;
}

static volatile sig_atomic_t child_pid_global;
static void forward_signal(int sig) {
  if (child_pid_global > 0) kill((pid_t)child_pid_global, sig);
}

static int supervise(int listener, pid_t child) {
  child_pid_global = child;
  struct sigaction sa = {.sa_handler = forward_signal};
  sigemptyset(&sa.sa_mask);
  sigaction(SIGINT, &sa, NULL);
  sigaction(SIGTERM, &sa, NULL);
  signal(SIGPIPE, SIG_IGN);

  int status = 0;
  bool child_done = false;
  while (!child_done) {
    struct pollfd pfd = {.fd = listener, .events = POLLIN};
    int ready = poll(&pfd, 1, 50);
    if (ready > 0 && (pfd.revents & POLLIN)) {
      struct seccomp_notif req;
      memset(&req, 0, sizeof(req));
      if (ioctl(listener, SECCOMP_IOCTL_NOTIF_RECV, &req) == 0) {
        int error = decide(req.pid, &req.data);
        /* The target may have died while we inspected it; only answer
         * if the notification is still valid. */
        if (ioctl(listener, SECCOMP_IOCTL_NOTIF_ID_VALID, &req.id) == 0) {
          struct seccomp_notif_resp resp = {
              .id = req.id,
              .val = 0,
              .error = error ? -error : 0,
              .flags = error ? 0 : SECCOMP_USER_NOTIF_FLAG_CONTINUE,
          };
          ioctl(listener, SECCOMP_IOCTL_NOTIF_SEND, &resp);
        }
      }
    }
    pid_t done = waitpid(child, &status, WNOHANG);
    if (done == child) child_done = true;
    else if (done < 0 && errno == ECHILD) child_done = true;
  }
  close(listener);
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  if (WIFSIGNALED(status)) {
    signal(WTERMSIG(status), SIG_DFL);
    raise(WTERMSIG(status));
    return 128 + WTERMSIG(status);
  }
  return 1;
}

/* ------------------------------------------------------------------ */

static void send_fd(int socket_fd, int fd) {
  char byte = 'x';
  struct iovec iov = {.iov_base = &byte, .iov_len = 1};
  char control[CMSG_SPACE(sizeof(int))];
  struct msghdr msg = {.msg_iov = &iov, .msg_iovlen = 1};
  msg.msg_control = control;
  msg.msg_controllen = sizeof(control);
  struct cmsghdr *cmsg = CMSG_FIRSTHDR(&msg);
  cmsg->cmsg_level = SOL_SOCKET;
  cmsg->cmsg_type = SCM_RIGHTS;
  cmsg->cmsg_len = CMSG_LEN(sizeof(int));
  memcpy(CMSG_DATA(cmsg), &fd, sizeof(int));
  if (sendmsg(socket_fd, &msg, 0) < 0) die("sendmsg");
}

static int recv_fd(int socket_fd) {
  char byte;
  struct iovec iov = {.iov_base = &byte, .iov_len = 1};
  char control[CMSG_SPACE(sizeof(int))];
  struct msghdr msg = {.msg_iov = &iov, .msg_iovlen = 1};
  msg.msg_control = control;
  msg.msg_controllen = sizeof(control);
  if (recvmsg(socket_fd, &msg, 0) < 0) die("recvmsg");
  struct cmsghdr *cmsg = CMSG_FIRSTHDR(&msg);
  if (!cmsg || cmsg->cmsg_type != SCM_RIGHTS) {
    fprintf(stderr, "ocean-sandbox: missing seccomp listener\n");
    _exit(EXIT_SANDBOX_ERROR);
  }
  int fd;
  memcpy(&fd, CMSG_DATA(cmsg), sizeof(int));
  return fd;
}

int main(int argc, char **argv) {
  int i = 1;
  if (argc == 2 && strcmp(argv[1], "--probe") == 0) {
    int abi = landlock_abi();
    printf("landlock_abi=%d\n", abi);
    return abi >= 1 ? 0 : EXIT_SANDBOX_ERROR;
  }
  for (; i < argc; i++) {
    if (strcmp(argv[i], "--") == 0) {
      i++;
      break;
    } else if (strcmp(argv[i], "--rw") == 0 && i + 1 < argc &&
               rw_count < MAX_PATHS) {
      rw_paths[rw_count++] = argv[++i];
    } else if (strcmp(argv[i], "--deny-read") == 0 && i + 1 < argc &&
               deny_read_count < MAX_PATHS) {
      deny_read[deny_read_count++] = argv[++i];
    } else if (strcmp(argv[i], "--deny-write") == 0 && i + 1 < argc &&
               deny_write_count < MAX_PATHS) {
      deny_write[deny_write_count++] = argv[++i];
    } else if (strcmp(argv[i], "--allow-file") == 0 && i + 1 < argc &&
               allow_files_count < MAX_PATHS) {
      allow_files[allow_files_count++] = argv[++i];
    } else if (strcmp(argv[i], "--allow-create-dir") == 0 && i + 1 < argc &&
               allow_create_dirs_count < MAX_PATHS) {
      allow_create_dirs[allow_create_dirs_count++] = argv[++i];
    } else if (strcmp(argv[i], "--proxy-port") == 0 && i + 1 < argc) {
      proxy_port = atoi(argv[++i]);
      if (proxy_port <= 0 || proxy_port > 65535) {
        fprintf(stderr, "ocean-sandbox: invalid --proxy-port\n");
        return EXIT_SANDBOX_ERROR;
      }
    } else {
      fprintf(stderr, "ocean-sandbox: unknown argument %s\n", argv[i]);
      return EXIT_SANDBOX_ERROR;
    }
  }
  if (i >= argc) {
    fprintf(stderr, "ocean-sandbox: missing command\n");
    return EXIT_SANDBOX_ERROR;
  }
  if (rw_count == 0) {
    fprintf(stderr, "ocean-sandbox: at least one --rw root is required\n");
    return EXIT_SANDBOX_ERROR;
  }
  int abi = landlock_abi();
  if (abi < 1) {
    fprintf(stderr,
            "ocean-sandbox: Landlock unavailable (kernel >= 5.13 required); "
            "refusing to run unsandboxed\n");
    return EXIT_SANDBOX_ERROR;
  }

  int pair[2];
  if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair) != 0)
    die("socketpair");
  pid_t child = fork();
  if (child < 0) die("fork");
  if (child == 0) {
    close(pair[0]);
    apply_landlock(abi);
    int listener = install_seccomp();
    send_fd(pair[1], listener);
    close(listener);
    close(pair[1]);
    execvp(argv[i], &argv[i]);
    fprintf(stderr, "ocean-sandbox: exec %s: %s\n", argv[i], strerror(errno));
    _exit(127);
  }
  close(pair[1]);
  int listener = recv_fd(pair[0]);
  close(pair[0]);
  return supervise(listener, child);
}
