/**
 * Browser-side HTTP client for `/api/dsh-auto-skills/*`.
 * Uses document-relative URLs (dropping leading slash) to stay compatible with
 * forward-mounted DSH Hosts (`<base href="./">`).
 */
const API_ROOT = '/api/dsh-auto-skills';
const PREFIX = API_ROOT.slice(1);
const REQUEST_TIMEOUT_MS = 15000;

export class ApiError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
  }
}

async function post(endpoint, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`${PREFIX}/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (controller.signal.aborted) throw new ApiError('timeout', 'timeout');
    throw new ApiError('unreachable', err instanceof Error ? err.message : String(err));
  }
  clearTimeout(timer);
  if (response.status === 401 || response.status === 403) throw new ApiError('forbidden', 'forbidden');
  if (response.status === 404 || response.status === 503) throw new ApiError('unavailable', 'unavailable');
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError('bad-response', 'bad response');
  }
  if (!payload || typeof payload !== 'object') throw new ApiError('bad-response', 'bad response');
  if (payload.ok !== true) {
    throw new ApiError('rejected', typeof payload.error === 'string' ? payload.error : 'rejected');
  }
  return payload;
}

export const fetchConfig = () => post('config', {});
export const saveConfig = (patch) => post('config/save', { patch });
export const fetchWorkspaces = () => post('workspaces', {});
export const fetchSkills = (req) => post('skills', req);
export const readSkill = (req) => post('skill/read', req);
export const writeSkill = (req) => post('skill/write', req);
export const batchSkills = (req) => post('skill/batch', req);
export const openSkillDir = (req) => post('skill/open-dir', req);
export const triggerReview = (req) => post('review/trigger', req);
