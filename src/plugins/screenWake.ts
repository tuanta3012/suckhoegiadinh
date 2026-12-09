import { registerPlugin } from '@capacitor/core';

export interface ScreenWakeStatus {
  enabled: boolean;
}

export interface ScreenWakePlugin {
  setKeepScreenOn(options: { enabled: boolean }): Promise<ScreenWakeStatus>;
}

export const ScreenWake = registerPlugin<ScreenWakePlugin>('ScreenWake');
