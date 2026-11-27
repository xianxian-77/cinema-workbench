import { teamoBaseUrl } from './image-settings';

export interface VideoCodexSettings {
  baseUrl: string;
  model: string;
  reasoningEffort: 'low' | 'medium' | 'high';
  keySource: 'teamo-image' | 'dedicated';
  hasKey: boolean;
}

export const DEFAULT_VIDEO_CODEX_SETTINGS: VideoCodexSettings = {
  baseUrl: teamoBaseUrl,
  model: 'gpt-6.2-astra',
  reasoningEffort: 'high',
  keySource: 'teamo-image',
  hasKey: false,
};
