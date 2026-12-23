export const REMOTE_SESSION_KEY = "animehub.remote.session.v1";

export function hasRemoteSession(): boolean {
  try {
    return Boolean(localStorage.getItem(REMOTE_SESSION_KEY));
  } catch {
    return false;
  }
}
