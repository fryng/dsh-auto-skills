/**
 * Browser half of dsh-auto-skills: one settings section for configuration
 * and per-workspace auto-skill management (view, edit, multi-select archive/delete).
 */
import { apply as mountSection } from './section-mount.js';

export const name = 'dsh-auto-skills-client';
export const inject = ['slots', 'locale'];

export { mountSection as apply };
