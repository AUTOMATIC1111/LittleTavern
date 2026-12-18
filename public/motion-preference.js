import { reactive } from 'vue';

export const motionPreferenceState = reactive({
  systemReduceMotion: false
});

export function setSystemReduceMotion(value) {
  motionPreferenceState.systemReduceMotion = Boolean(value);
}
