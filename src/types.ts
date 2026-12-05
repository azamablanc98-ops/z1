export type ScreenId =
  | 'dashboard'
  | 'channels'
  | 'dataset'
  | 'library'
  | 'video_detail'
  | 'video_review'
  | 'compare'
  | 'bible'
  | 'niches'
  | 'studio'
  | 'settings';

export type JobType =
  | 'scrape'
  | 'transcribe'
  | 'score'
  | 'dissect'
  | 'aggregate'
  | 'build_bible'
  | 'niche';

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface Channel {
  id: string;
  name: string;
  handle: string;
  description?: string;
  url?: string;
  avatar_url?: string;
  subscriber_text?: string;
  total_videos_on_channel?: number;
  subs: number;
  niche: string;
  language: string;
  video_count: number;
  viral_count: number;
  flop_count: number;
  last_scraped_at: string | null;
  transcribed_count?: number;
  scored_count?: number;
  dissected_count?: number;
}

export interface AddChannelPayload {
  url: string;
  name?: string;
  description?: string;
  niche?: string;
  avatar_url?: string;
  subs?: number;
  subscriber_text?: string;
  total_videos_on_channel?: number;
  language?: string;
}

export interface VerifyChannelResult {
  exists: boolean;
  channel_id?: string;
  url: string;
  handle: string;
  name: string;
  description: string;
  avatar_url?: string;
  niche: string;
  subs: number;
  subscriber_text?: string;
  video_count_text?: string;
  total_videos_on_channel?: number;
  recent_titles?: string[];
  language: string;
  verified_from_backend: boolean;
  verified_from_youtube?: boolean;
}

export interface StartJobPayload {
  type: JobType;
  channel_id?: string;
  video_ids?: string[];
  force_redissect?: boolean;
  niche?: string;
  max_videos?: number;
  include_scripts?: boolean;
  viral_threshold?: number;
  flop_threshold?: number;
}

export interface StartJobResponse {
  job_id: string;
}

export interface JobPollResponse {
  status: JobStatus;
  progress: number;
  log: string[];
}

export interface TrackedJob {
  job_id: string;
  type: JobType;
  channel_id?: string;
  channel_name?: string;
  niche?: string;
  status: JobStatus;
  progress: number;
  log: string[];
  created_at: string;
  updated_at: string;
}

export type VideoLabel = 'viral' | 'semi_viral' | 'ok' | 'flop';

export interface VideoSummary {
  id: string;
  channel_id: string;
  title: string;
  views: number;
  duration: number;
  published_at: string;
  rel_score: number;
  label: VideoLabel;
  topic: string;
  transcript_quality: number;
}

export interface VideoQueryParams {
  channel_id?: string;
  label?: VideoLabel | '';
  topic?: string;
  sort?: string;
  q?: string;
}

export interface VideoSnapshot {
  views: number;
  scraped_at: string;
}

export type DissectionSectionName =
  | 'hook'
  | 'context'
  | 'story'
  | 'twist'
  | 'payoff'
  | 'other';

export interface DissectionSection {
  name: DissectionSectionName;
  text: string;
  start_pct: number;
  end_pct: number;
}

export interface VideoDissection {
  sections: DissectionSection[];
  hook: {
    type: string;
    withholds: string[];
    open_loops: number;
  };
  transitions: string[];
  reveal_position_pct: number;
  retention_devices: string[];
  twist_type: string;
  payoff_type: string;
  topic: string;
  emotion: string;
}

export interface DecisionAnswerNoul {
  type: 'noul';
  noul: number;
  confidence: number;
}

export interface DecisionAnswerChoice {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export interface DecisionAnswerScore {
  type: 'score';
  score: number;
  legend: Record<string, string>;
  probabilities: Record<string, number>;
  confidence: number;
}

export type DecisionAnswer =
  | DecisionAnswerNoul
  | DecisionAnswerChoice
  | DecisionAnswerScore;

export interface DecisionEvaluation {
  model: string;
  answers: Record<string, DecisionAnswer>;
  evaluated_at: string;
}

export interface VideoDetailRecord {
  videoId: string;
  channelId: string;
  transcript: string;
  snapshots: VideoSnapshot[];
  dissection?: VideoDissection;
  decisionScore?: DecisionEvaluation;
}

export interface VideoDetailResponse {
  video: VideoSummary;
  transcript: string;
  snapshots: VideoSnapshot[];
  dissection?: VideoDissection;
  decisionScore?: DecisionEvaluation;
}

export interface FeatureBucketStats {
  hook_types: Record<string, number>;
  avg_words_per_section: Record<string, number>;
  avg_duration: number;
  top_transitions: Array<{ phrase: string; count: number }>;
  viral_rate: number;
}

export interface CompareChannelStats {
  channel_id: string;
  channel_name: string;
  handle: string;
  viral_rate: number;
  viral: FeatureBucketStats;
  flop: FeatureBucketStats;
}

export interface CompareStatsResponse {
  channels: CompareChannelStats[];
}

export type BibleScope = 'global' | 'niche' | 'channel';

export interface BibleRule {
  rule: string;
  evidence_n: number;
  lift: number;
  confidence: number | string;
  examples: string[];
}

export interface BibleBeat {
  beat: string;
  start_pct: number;
  end_pct: number;
  word_budget: number;
}

export interface BibleResponse {
  scope?: BibleScope;
  target_id?: string;
  markdown: string;
  rules: BibleRule[];
  blueprint: BibleBeat[];
  generated_at: string;
}

export interface NicheTopic {
  topic: string;
  viral_rate: number;
  trend: 'up' | 'down' | 'flat';
}

export interface NicheItem {
  id?: string;
  niche: string;
  demand: number;
  hit_rate: number;
  saturation: number;
  fit: number;
  score: number;
  top_topics: NicheTopic[];
  decisionSummary?: DecisionEvaluation;
}

export interface SearchGroundingSource {
  title: string;
  uri: string;
}

export interface SearchGroundingResponse {
  model: string;
  answer: string;
  sources: SearchGroundingSource[];
}

export interface DeepResearchStatus {
  interactionId: string;
  status: string;
  outputText: string;
  thoughts: string[];
  error?: string | null;
}

export interface AppSettings {
  viralThreshold: number;
  flopThreshold: number;
}

export interface ToastMessage {
  id: string;
  type: 'error' | 'success' | 'info';
  title: string;
  message?: string;
}

export interface StoryFinderSource {
  title: string;
  uri: string;
}

export interface StoryFinderStory {
  id: string;
  title: string;
  topic: string;
  niche: string;
  hook_angle: string;
  detailed_story: string;
  key_facts: string[];
  credibility_note: string;
  sources: StoryFinderSource[];
}

export interface StoryFinderResponse {
  model: string;
  niche: string;
  topic_filter: string;
  stories: StoryFinderStory[];
  grounding_sources: StoryFinderSource[];
  generated_at: string;
}

export interface GeneratedScriptSection {
  name: DissectionSectionName;
  text: string;
  start_pct: number;
  end_pct: number;
  visual_cue: string;
  pacing_note: string;
}

export interface GeneratedScriptResult {
  model: string;
  knowledge_amount: number;
  niche: string;
  topic: string;
  title_ideas: string[];
  hook_type_used: string;
  payoff_type_used?: string;
  knowledge_used_summary: string;
  applied_patterns: string[];
  estimated_duration_sec: number;
  total_words: number;
  sections: GeneratedScriptSection[];
  full_voiceover_script: string;
  sources_cited: StoryFinderSource[];
  generated_at: string;
}

export interface FlopTopicRisk {
  topic: string;
  total: number;
  flopCount: number;
  okCount: number;
  winnerCount: number;
  flopRatePct: number;
  avgViews: number;
}

export interface LocalFlopDiagnostics {
  totalCount: number;
  flopCount: number;
  okCount: number;
  semiViralCount: number;
  viralCount: number;
  winnerCount: number;
  flopRatePct: number;
  avgDurationFlop: number;
  avgDurationWinner: number;
  avgOpenLoopsFlop: number;
  avgOpenLoopsWinner: number;
  avgRevealPctFlop: number;
  avgRevealPctWinner: number;
  avgWordsFlop: number;
  avgWordsWinner: number;
  weakestHooks: Array<{
    type: string;
    flopCount: number;
    winnerCount: number;
    flopSharePct: number;
  }>;
  weakestPayoffs: Array<{
    type: string;
    flopCount: number;
    winnerCount: number;
    flopSharePct: number;
    exampleTitle?: string;
    examplePayoff?: string;
  }>;
  recapEndingStats: {
    flopRecapCount: number;
    flopWithTranscriptCount: number;
    winnerRecapCount: number;
    winnerWithTranscriptCount: number;
    flopRecapPct: number;
    winnerRecapPct: number;
  };
  flopHookPayoffExamples: Array<{
    id: string;
    title: string;
    views: number;
    hookType: string;
    hookText: string;
    payoffType: string;
    payoffText: string;
    hasRecapEnding: boolean;
  }>;
  topicRisks: FlopTopicRisk[];
  worstFlopVideos: Array<{
    id: string;
    title: string;
    views: number;
    rel_score: number;
    duration: number;
    topic: string;
    label: VideoLabel;
    hasTranscript: boolean;
    hasDissection: boolean;
  }>;
}

export interface FlopAuditReason {
  title: string;
  severity: 'kritis' | 'tinggi' | 'sedang';
  evidence: string;
  explanation: string;
  fix: string;
}

export interface FlopNoNoRule {
  dont: string;
  why_fails: string;
  do_instead: string;
  example_bad_title?: string;
}

export interface FlopNoNoTopic {
  topic_angle: string;
  flop_signal: string;
  why_viewers_skip: string;
  safe_viral_pivot: string;
}

export interface FlopAuditReport {
  scope: BibleScope;
  target_id?: string;
  scope_label: string;
  model: string;
  diagnosis_summary: string;
  why_flop_reasons: FlopAuditReason[];
  no_no_rules: FlopNoNoRule[];
  no_no_topics: FlopNoNoTopic[];
  anti_flop_checklist: string[];
  analyzed_flop_count: number;
  analyzed_viral_count: number;
  generated_at: string;
}

export interface ViralTopicStat {
  topic: string;
  total: number;
  viralCount: number;
  semiViralCount: number;
  winnerCount: number;
  okCount: number;
  flopCount: number;
  winnerRatePct: number;
  avgViews: number;
  medianViews: number;
  bestTitle: string;
  bestViews: number;
}

export interface HookPerformanceStat {
  type: string;
  total: number;
  winnerCount: number;
  flopCount: number;
  winnerRatePct: number;
  avgViews: number;
  exampleTitle?: string;
  exampleHook?: string;
}

export interface PayoffPerformanceStat {
  type: string;
  total: number;
  winnerCount: number;
  flopCount: number;
  winnerRatePct: number;
  avgViews: number;
  exampleTitle?: string;
  examplePayoff?: string;
}

export interface LocalViralGuidelinesStats {
  totalCount: number;
  viralCount: number;
  semiViralCount: number;
  winnerCount: number;
  okCount: number;
  flopCount: number;
  winnerRatePct: number;
  dissectedCount: number;
  transcribedCount: number;
  avgDurationWinner: number;
  recommendedDurationRange: { min: number; max: number };
  avgDurationAll: number;
  avgWordsWinner: number;
  avgWordsAll: number;
  avgOpenLoopsWinner: number;
  avgRevealPctWinner: number;
  avgWordsPerSectionWinner: Record<string, number>;
  topTransitionsWinner: Array<{ phrase: string; count: number }>;
  topRetentionDevicesWinner: Array<{ device: string; count: number }>;
  topTwistTypesWinner: Array<{ type: string; count: number }>;
  topPayoffTypesWinner: Array<{ type: string; count: number }>;
  topicLeaderboard: ViralTopicStat[];
  hookLeaderboard: HookPerformanceStat[];
  payoffLeaderboard: PayoffPerformanceStat[];
  winnerHookPayoffPairs: Array<{
    id: string;
    title: string;
    views: number;
    label: VideoLabel;
    hookType: string;
    hookText: string;
    twistType: string;
    payoffType: string;
    payoffText: string;
  }>;
  topWinnerVideos: Array<{
    id: string;
    title: string;
    views: number;
    rel_score: number;
    duration: number;
    topic: string;
    label: VideoLabel;
    hookType: string;
    payoffType?: string;
    hasTranscript: boolean;
    hasDissection: boolean;
  }>;
}

export interface ViralTopicCriterion {
  criterion_name: string;
  priority: 'wajib' | 'tinggi' | 'pendukung';
  requirement: string;
  data_evidence: string;
  proven_angles: string[];
}

export interface TopicRubricCheck {
  question: string;
  pass_condition: string;
  fail_signal: string;
}

export interface ScriptBeatGuideline {
  beat: string;
  time_range_sec: string;
  pct_range: string;
  word_target: string;
  retention_goal: string;
  writing_instruction: string;
  trigger_phrases: string[];
}

export interface HookFormulaTemplate {
  formula_name: string;
  template: string;
  best_for: string;
  example_from_data: string;
}

export interface ViralGuidelinesReport {
  scope: BibleScope;
  target_id?: string;
  scope_label: string;
  model: string;
  executive_summary: string;
  viral_topic_criteria: ViralTopicCriterion[];
  topic_scoring_rubric: TopicRubricCheck[];
  script_structure_blueprint: ScriptBeatGuideline[];
  hook_formulas: HookFormulaTemplate[];
  pacing_and_style_rules: string[];
  script_review_checklist: string[];
  analyzed_total_count: number;
  analyzed_winner_count: number;
  generated_at: string;
}

export interface VideoBenchmarkComparisonItem {
  metric: string;
  uploaded_value: string;
  viral_benchmark: string;
  status: 'lolos' | 'perlu_revisi' | 'kritis';
  note: string;
}

export interface VideoTimelineSegmentAudit {
  segment: string;
  timestamp: string;
  start_sec: number;
  what_happens_now: string;
  diagnosis: 'kuat' | 'lemah' | 'kritis';
  exact_revision: string;
}

export interface VideoRevisionAction {
  priority: 'kritis' | 'tinggi' | 'sedang';
  area: string;
  current_issue: string;
  exact_fix: string;
  data_reason: string;
}

export interface RewrittenHookOption {
  angle_name: string;
  hook_line: string;
  visual_action: string;
  why_it_fits_data: string;
}

export interface UploadedVideoReviewReport {
  id: string;
  file_name: string;
  file_size_bytes: number;
  mime_type: string;
  working_title?: string;
  scope_label: string;
  model: string;
  viral_readiness_label: 'Siap Viral' | 'Butuh Revisi Ringan' | 'Wajib Revisi Mayor';
  overall_verdict: string;
  detected_topic: string;
  detected_hook_type: string;
  detected_transcript: string;
  estimated_duration_sec: number;
  estimated_reveal_pct: number;
  open_loops_count: number;
  visual_and_editing_notes: string;
  what_already_works: string[];
  why_it_might_flop_now: string[];
  benchmark_comparison: VideoBenchmarkComparisonItem[];
  timeline_breakdown: VideoTimelineSegmentAudit[];
  revision_action_plan: VideoRevisionAction[];
  rewritten_hook_options: RewrittenHookOption[];
  revised_voiceover_script: string;
  recommended_titles: string[];
  workspace_videos_referenced: number;
  workspace_dissected_referenced: number;
  created_at: string;
}

export interface ScriptRevisionDraft {
  title?: string;
  topic?: string;
  niche?: string;
  storyInfo?: string;
  script: string;
  sourceLabel?: string;
}

export interface ScriptRevisionIssue {
  severity: 'kritis' | 'tinggi' | 'sedang';
  area: string;
  problem: string;
  data_benchmark: string;
  fix_applied: string;
}

export interface ScriptRevisionChange {
  part: string;
  before_excerpt: string;
  after_excerpt: string;
  reason: string;
}

export interface ScriptRevisionHookOption {
  angle_name: string;
  hook_line: string;
  why_better: string;
}

export interface RevisedScriptResult {
  model: string;
  knowledge_amount: number;
  niche: string;
  topic: string;
  hook_type_used?: string;
  payoff_type_used?: string;
  readiness_before: 'Siap Viral' | 'Butuh Revisi Ringan' | 'Wajib Revisi Mayor';
  diagnosis_summary: string;
  applied_guidelines: string[];
  issues_found: ScriptRevisionIssue[];
  changes_made: ScriptRevisionChange[];
  hook_alternatives: ScriptRevisionHookOption[];
  revised_title_ideas: string[];
  revised_sections: GeneratedScriptSection[];
  revised_full_script: string;
  estimated_duration_sec: number;
  original_words: number;
  revised_words: number;
  generated_at: string;
}

export interface GeminiModelUsageStat {
  model: string;
  label: string;
  requestsToday: number;
  tokensToday: number;
  requestsLastMinute: number;
  errors429Today: number;
  cooldownRemainingSec: number;
  defaultDailyLimit: number;
  defaultRpmLimit: number;
}

export interface GeminiQuotaSnapshot {
  pacificDate: string;
  resetsInSec: number;
  keyConfigured: boolean;
  totals: {
    requestsToday: number;
    tokensToday: number;
    requestsLastMinute: number;
    errors429Today: number;
    activeCooldownCount: number;
  };
  primaryModel: string;
  models: GeminiModelUsageStat[];
  lastQuotaError: {
    model: string;
    message: string;
    at: string;
  } | null;
  updatedAt: string;
}



