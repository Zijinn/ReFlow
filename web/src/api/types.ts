export interface ServerStatus {
  status: "ready" | "degraded"
  version: string
  api_version: string
  database_ready: boolean
  library_epoch?: string
  capabilities: string[]
  device_auth_required: boolean
  device_authenticated: boolean
}

export interface Device {
  id: string
  name: string
  platform: "web" | "ipad" | "windows" | "macos" | "ios" | "android"
  last_seen_at: string | null
  created_at: string
  revoked_at: string | null
}

export type SyncProviderID =
  | "freshrss"
  | "google_reader"
  | "miniflux"
  | "fever"
  | "feedbin"
  | "nextcloud_news"
  | "webdav"
  | "icloud"

export interface SyncProvider {
  id: SyncProviderID
  name: string
}

export interface SyncCredentials {
  username?: string
  password?: string
  api_key?: string
  token?: string
}

export interface SyncAccount {
  id: string
  provider: SyncProviderID
  name: string
  endpoint: string
  enabled: boolean
  allow_private_network: boolean
  sync_interval_minutes: number
  last_sync_at: string | null
  next_sync_at: string | null
  last_attempt_at: string | null
  last_error_code: string | null
  last_error_message: string | null
  created_at: string
  updated_at: string
}

export type AIProviderID = "openai_compatible" | "ollama" | "magpie"

export interface AIProvider {
  id: AIProviderID
  name: string
}

export interface AIProfile {
  id: string
  provider: AIProviderID
  name: string
  endpoint: string
  model: string
  enabled: boolean
  allow_private_network: boolean
  remote_content_approved: boolean
  is_default: boolean
  last_used_at: string | null
  last_error_code: string | null
  last_error_message: string | null
  created_at: string
  updated_at: string
}

export interface AIUsage {
  input_tokens: number
  output_tokens: number
  total_tokens: number
}

export type AIOperation =
  "summary" | "title_translation" | "translation" | "key_points" | "academic_tags"

export interface AIResult {
  id: string
  ai_profile_id: string | null
  entry_id: string
  operation: AIOperation
  language: string
  input_hash: string
  result_text: string
  usage: AIUsage
  created_at: string
}

/**
 * Both paper-context AI endpoints (`/ai/paper-chat`, `/ai/daily-digest`) answer
 * 202 with the same envelope the chat already uses: a job to poll and the
 * session the assistant message lands in.
 */
export interface AIResearchStartResponse {
  job: Job
  session: AIChatSession
}

export interface AIChatMessage {
  id: string
  role: "user" | "assistant"
  content: string
  /** Only an assistant row carries these (`internal/storage/ai.go`
   *  SaveAIChatAssistantAndUsage); every other row is stored as `{}`. */
  metadata?: { provider?: string; model?: string }
  status: "pending" | "streaming" | "completed" | "failed"
  usage: Partial<AIUsage>
  created_at: string
}

export interface AIChatSession {
  id: string
  ai_profile_id: string | null
  entry_id: string | null
  title: string
  messages: AIChatMessage[]
  created_at: string
  updated_at: string
}

export interface ZoteroStatus {
  available: boolean
  editable: boolean
  library_id?: string
  library_name?: string
  collection_id?: string
  collection_name?: string
  error_message?: string
}

export interface ZoteroExport {
  entry_id: string
  zotero_item_key?: string
  library_id?: string
  library_name?: string
  collection_id?: string
  collection_name?: string
  metadata_fingerprint: string
  exported_at: string
  updated_at: string
}

export interface EntryZoteroStatus {
  saved: boolean
  export?: ZoteroExport
}

export interface ZoteroSaveResult {
  saved: boolean
  duplicate: boolean
  doi?: string
  target: ZoteroStatus
  export: ZoteroExport
}

export type ViewMode = "compact" | "standard" | "card" | "magazine" | "image"

export interface Feed {
  id: string
  url: string
  canonical_url: string
  site_url: string | null
  title: string
  description: string | null
  icon_url: string | null
  format: "rss" | "atom" | "json" | null
  content_kind: "general" | "literature" | "video" | "social"
  last_checked_at: string | null
  last_success_at: string | null
  next_check_at: string | null
  failure_count: number
  last_error_code: string | null
  last_error_message: string | null
  created_at: string
  updated_at: string
}

export interface Subscription {
  latest_published_at?: string | null
  primary_published_at?: string | null
  next_check_at?: string | null
  supplement?: {
    provider: "crossref" | "wiley" | "qiushi"
    existing_feed_id?: string
    enabled: boolean
    active: boolean
    last_checked_at: string | null
    last_success_at: string | null
    last_error: string | null
  }
  id: string
  feed_id: string
  folder_id: string | null
  position: number
  title: string
  icon_url: string | null
  feed_url: string
  site_url: string | null
  unread_count: number
  failure_count: number
  last_error_code: string | null
  last_error_message: string | null
  last_success_at: string | null
  view_mode: ViewMode
  refresh_policy: "inherit" | "fixed" | "intelligent" | "never"
  refresh_interval_minutes: number
  hide_from_timeline: boolean
  created_at: string
  updated_at: string
}

export interface Folder {
  id: string
  parent_id: string | null
  name: string
  position: number
  created_at: string
  updated_at: string
}

export interface Tag {
  id: string
  name: string
  color: string | null
  position: number
  created_at: string
}

export interface Rule {
  id: string
  name: string
  enabled: boolean
  priority: number
  conditions: Record<string, unknown>
  actions: Record<string, unknown>
  created_at: string
  updated_at: string
}

export interface SavedFilter {
  id: string
  name: string
  query: Record<string, unknown>
  position: number
  created_at: string
  updated_at: string
}

export interface EntryState {
  is_read: boolean
  is_starred: boolean
  is_read_later: boolean
  updated_at: string
}

export interface Entry {
  guid?: string
  id: string
  feed_id: string
  feed_title: string
  canonical_url: string | null
  title: string
  author: string | null
  summary: string | null
  published_at: string
  discovered_at: string
  lead_image_url: string | null
  audio_url?: string | null
  video_url?: string | null
  language?: string | null
  doi?: string | null
  ai_translated_title?: string | null
  ai_summary?: string | null
  tag_ids: string[]
  state: EntryState
}

export interface EntryDetail extends Entry {
  sanitized_html: string
  readability_html: string | null
}

export interface EntrySourceCount {
  feed_id: string
  title: string
  total: number
  unread: number
}

export interface EntryPage {
  source_counts?: EntrySourceCount[]
  items: Entry[]
  next_cursor: string | null
}

export interface Job {
  id: string
  kind: string
  state: "queued" | "running" | "succeeded" | "failed" | "cancelled"
  progress_current: number
  progress_total: number
  scheduled_at: string
  started_at: string | null
  finished_at: string | null
  error_code: string | null
  error_message: string | null
  created_at: string
  updated_at: string
}

export interface ListResponse<T> {
  items: T[]
}

export type ResearchKind = "research" | "submitted" | "published"

export interface ResearchStage {
  name: string
  done: boolean
  children: ResearchStage[]
}

export interface SubmissionRecord {
  journal: string
  date: string
  status: string
}

/**
 * Research-workbench tag palette entry. Distinct from the library `Tag`:
 * these live under `/research/tags`; a paper wears several of them at once.
 * The list endpoint returns them ordered by `position` ascending, which is the
 * user's own priority order (drag/edit happens in the preferences "tags" pane).
 *
 * `color` is the user's own pick out of the eight badge tints; `""` means "no
 * explicit colour", in which case the tint falls back to the palette index (see
 * `tagBadgeClass` in the workbench utils).
 *
 * `color_enabled` says whether this tag claims the block of colour at the head of
 * the rows that wear it. A grouping tag ("合作者", "实证") organises papers rather
 * than ranking them, and it need not speak for the row. The chip and its dot ignore
 * this flag — turning it off keeps `color` painted on them, and returns the row head
 * to whichever label still claims it.
 */
export interface ResearchTag {
  id: string
  name: string
  position: number
  color: string
  color_enabled: boolean
}

export interface ResearchPaper {
  id: string
  kind: ResearchKind
  position: number
  title: string
  authors: string[]
  keywords: string[]
  file_path: string
  next_action: string
  notes: string
  research_area: string
  status: string
  // 指派顺序（不是调色板顺序），无标签恒为 []。
  tag_ids: string[]
  target_journal: string
  stages: ResearchStage[]
  current_journal: string
  submission_date: string
  manuscript_id: string
  submission_count: number
  target_level: string
  editor: string
  deadline: string
  history: SubmissionRecord[]
  abstract: string
  journal: string
  language: string
  year: string
  volume: string
  issue: string
  pages: string
  doi: string
  citations: number | null
  citation_source: string
  citation_updated_at: string
  last_updated: string
  created_at: string
  updated_at: string
}

export interface ResearchPaperPatch {
  title?: string
  authors?: string[]
  keywords?: string[]
  file_path?: string
  next_action?: string
  notes?: string
  research_area?: string
  status?: string
  // 缺省＝不碰标签，[]＝清空；未知 id 服务端照收，前端只负责把它们渲染成占位。
  tag_ids?: string[]
  target_journal?: string
  stages?: ResearchStage[]
  current_journal?: string
  submission_date?: string
  manuscript_id?: string
  submission_count?: number
  target_level?: string
  editor?: string
  deadline?: string
  history?: SubmissionRecord[]
  abstract?: string
  journal?: string
  language?: string
  year?: string
  volume?: string
  issue?: string
  pages?: string
  doi?: string
  citations?: number | null
  citation_source?: string
}

export type LibraryScope =
  | { kind: "today"; title: "Today" }
  | { kind: "unread"; title: "Unread" }
  | { kind: "literature"; title: "Literature" }
  | { kind: "saved"; title: "Saved" }
  | { kind: "all"; title: "All feeds" }
  | { kind: "feed"; id: string; title: string; state?: "unread" | "starred" }
  | { kind: "folder"; id: string; title: string; state?: "unread" | "starred" }
  | { kind: "tag"; id: string; title: string; state?: "unread" | "starred" }
  | { kind: "filter"; id: string; title: string; query: Record<string, unknown> }

/* ── 长任务（个人工作台的第二个模块）─────────────────────────────────────
   模型：主线 thread → 层 layer（顺序解锁闸）→ 任务 item（与层多对多）→ 步 step。
   派生字段（`unlocked` / `progress` / `status` / `stats` / `closed`）全部由服务端
   算好：`GET /tasks/threads` 一次返回整棵树，前端不做任何本地推导，否则客户端的
   补丁迟早和后端那份口径漂开。 */

/** 一条任务在整块板子上的状态；`locked` 是"所在层还没解锁"，不是"没开始"。 */
export type TaskItemStatus = "active" | "locked" | "unstarted" | "overdue" | "closed"

/** 步：任务里最小的一颗勾。 */
export interface TaskStep {
  id: string
  name: string
  done: boolean
  position: number
  done_at: string
}

/**
 * 指派：一个任务落在某一层里的那一份。同一个任务可以同时落在几层里，
 * 每层一颗独立的日子区间与一套步；卡面（card）就是这条指派。
 */
export interface TaskAssignment {
  id: string
  layer_id: string
  layer_position: number
  position: number
  start_date: string
  due_date: string
  closed: boolean
  closed_at: string
  steps: TaskStep[]
}

/** 这条任务在全部层里的步数合计（卡面上那一行按本层指派自己算）。 */
export interface TaskItemStats {
  total_steps: number
  done_steps: number
}

export interface TaskItem {
  id: string
  title: string
  notes: string
  position: number
  /** 可选的论文关联；`null` 是没挂，取消关联要显式写回 `null`。 */
  paper_id: string | null
  closed_at: string
  closed: boolean
  /** 这条任务落在几层里；> 1 时卡面才挂「跨 N 层」那颗药丸。 */
  layer_count: number
  /** 跨全部层的总进度 0-100，服务端算的：同一个任务的两张卡读同一个数。 */
  progress: number
  status: TaskItemStatus
  stats: TaskItemStats
  assignments: TaskAssignment[]
}

export interface TaskLayer {
  id: string
  name: string
  position: number
  /** 上一层收口（或这一层被强制解锁）之后为 true。 */
  unlocked: boolean
  forced_unlock: boolean
  item_count: number
  closed_count: number
}

/**
 * 一条主线的五档计数。`slots` / `slots_closed` 数的是"卡"（指派）而不是任务：
 * 挂在两层里的任务算两个槽位，所以抬头那一行 `3/13` 是槽位收口数。
 */
export interface TaskStats {
  active: number
  locked: number
  unstarted: number
  overdue: number
  closed: number
  total: number
  slots: number
  slots_closed: number
}

export interface TaskThread {
  id: string
  name: string
  position: number
  archived: boolean
  /** 脑图视图导入时保存的 Markdown 源；层级树仍是权威结构。 */
  map_markdown: string
  layers: TaskLayer[]
  items: TaskItem[]
  stats: TaskStats
}

/** 即时任务：扁平的一条，不挂层、不参与解锁链。 */

export interface DidaSyncStatus {
  available: boolean
  project: string
  command?: string
  reason?: string
}

export interface DidaSyncAction {
  action: string
  reflow_id?: string
  dida_id?: string
  title?: string
  reason?: string
}

export interface DidaSyncResult {
  project: { id: string; name: string; kind?: string }
  dry_run: boolean
  seed?: string
  state_file: string
  created_in_dida: number
  created_in_reflow: number
  updated_in_dida: number
  updated_in_reflow: number
  actions?: DidaSyncAction[]
  conflicts?: DidaSyncAction[]
  orphans?: DidaSyncAction[]
  skipped?: DidaSyncAction[]
}

export interface RemindersSyncStatus {
  available: boolean
  list_name: string
  list_id?: string
  list_exists: boolean
  reminder_count: number
  linked_tasks: number
  last_sync?: string
  permission_required?: boolean
  reason?: string
}

export type RemindersSyncDirection = "merge" | "push" | "pull"

export interface RemindersSyncAction {
  action: string
  reflow_id?: string
  reminder_id?: string
  title?: string
  reason?: string
}

export interface RemindersSyncResult {
  direction: RemindersSyncDirection
  dry_run: boolean
  list: { id?: string; name: string }
  state_file: string
  created_in_reminders: number
  created_in_reflow: number
  updated_in_reminders: number
  updated_in_reflow: number
  conflicts?: RemindersSyncAction[]
  orphans?: RemindersSyncAction[]
  skipped?: RemindersSyncAction[]
  actions?: RemindersSyncAction[]
}

export interface QuickTask {
  id: string
  title: string
  notes: string
  tags: string[]
  start_date: string
  due_date: string
  /** 从论文下一步行动生成的任务会带回来源论文；手动任务为 null。 */
  paper_id: string | null
  completed_at: string
  completed: boolean
  archived?: boolean
  position: number
}
