// Shared by browser playback, native adapters and exports. Track state only
// gates visibility/audio; clip-level volume and opacity are applied afterwards.
export function trackEffects(project, track) {
  const states = project.trackStates || {};
  const state = states[track] || {};
  const solo = Object.values(states).some((s) => s?.solo === true);
  return {
    visible: !state.hidden,
    audible: !state.muted && (!solo || state.solo === true),
    locked: state.locked === true,
  };
}
