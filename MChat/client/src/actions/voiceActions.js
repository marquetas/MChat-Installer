import { store } from '../store/index.js';

export function setVoiceState(patch) {
  store.setState({ voice: { ...(store.getState().voice || {}), ...patch } });
}
