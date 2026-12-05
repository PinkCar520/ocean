import { registerBundledSkill, getBundledSkills } from '../bundledSkills.js';

let initialized = false;

/** Ocean-native example of the reference bundled verify mechanism.
 * The reference's imported Markdown assets are absent from restored-src.
 * Do not represent this original guide as copied Claude skill content. */
export function discoverBundledSkills() {
  if (process.env.OCEAN_ENABLE_BUNDLED_SKILLS !== '1') return [];
  if (!initialized) {
    registerBundledSkill({
      name: 'ocean-verify',
      description: 'Verify a code change against actual execution and test evidence.',
      content: 'Use the extracted verification reference when available. Inspect the change, run relevant tests with normal permissions, and report exact results and unresolved gaps. Never claim unexecuted tests passed.',
      files: {
        'references/verification.md': '# Verification\n\nIdentify the changed production path. Check the real caller and exact revision. Run targeted regression tests, then relevant broader checks. Report command, result, and any blocked validation. Do not change tests to hide a failure.\n',
      },
    });
    initialized = true;
  }
  return getBundledSkills();
}
