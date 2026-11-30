export interface MessageNode {
  id: string;
  parentId?: string | null;
  createdAt?: string | number | Date | null;
}
const time = (node: MessageNode) => new Date(node.createdAt || 0).getTime();

export function getSiblings<T extends MessageNode>(nodes: readonly T[], parentId: MessageNode['parentId']): T[] {
  return nodes.filter(node => node.parentId === parentId).sort((a,b) => time(a)-time(b));
}
export function getBranchMetadata(messages: readonly MessageNode[], nodes: readonly MessageNode[]) {
  const totalBranches: Record<string, number> = {};
  const branchIndex: Record<string, number> = {};
  for (const message of messages) {
    const siblings = getSiblings(nodes, message.parentId);
    totalBranches[message.id] = siblings.length;
    branchIndex[message.id] = siblings.findIndex(node => node.id === message.id);
  }
  return { totalBranches, branchIndex };
}
export function getActivePath<T extends MessageNode>(nodes: readonly T[], leafId: string | null): T[] {
  const target = leafId || [...nodes].sort((a,b) => time(b)-time(a))[0]?.id;
  if (!target) return [];
  const byId = new Map(nodes.map(node => [node.id,node]));
  const seen = new Set<string>();
  const result: T[] = [];
  let current = byId.get(target);
  while (current) {
    if (seen.has(current.id)) return [];
    seen.add(current.id);
    result.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return result.reverse();
}
export function getLatestDescendant(nodes: readonly MessageNode[], id: string): string | null {
  const seen = new Set<string>();
  let current = id;
  for (;;) {
    if (seen.has(current)) return null;
    seen.add(current);
    const child = nodes.filter(node => node.parentId === current).sort((a,b) => time(b)-time(a))[0];
    if (!child) return current;
    current = child.id;
  }
}
