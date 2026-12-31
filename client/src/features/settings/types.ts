import type { AgentModeScenariosConfig, ConfiguredTextModelProvider, FileParserConfig, ImageModelConfig, ImageModelProfiles, TextModelConfig, TextModelProfiles } from '../../shared/types';

export interface SettingsPageState {
  textModel: Omit<TextModelConfig, 'context_length_limit' | 'concurrency_limit' | 'output_token_limit' | 'temperature'> & {
    context_length_limit: number | '';
    concurrency_limit: number | '';
    output_token_limit: number | '';
    temperature: number | '';
    provider: ConfiguredTextModelProvider;
  };
  textModelProfiles: TextModelProfiles;
  imageModel: Omit<ImageModelConfig, 'concurrency_limit'> & {
    concurrency_limit: number | '';
  };
  imageModelProfiles: ImageModelProfiles;
  fileParser: FileParserConfig;
  jev: {
    base_url: string;
    model_name: string;
    api_key: string;
  };
  agentModeScenarios: AgentModeScenariosConfig;
  general: {
    developer_mode: boolean;
    developer_token_stats_auto_open: boolean;
    text_request_queue_limit: number | '';
  };
}
