-- Schema & Row Level Security (RLS) cho Giáo viên AI Toán THCS (Supabase)
-- Chạy 1 lần trong Supabase Dashboard -> SQL Editor -> New Query

-- 1. Bảng profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('student', 'admin')) default 'student',
  student_code text,
  full_name text not null,
  ho_ten_chuan_hoa text,
  class_name text,
  auth_email text,
  approved boolean not null default true,
  locked boolean not null default false,
  hidden_from_roster boolean not null default false,
  created_at timestamptz not null default now(),
  last_login_at timestamptz,
  unique (ho_ten_chuan_hoa, class_name)
);

-- 2. Bảng settings
create table if not exists public.settings (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  lang_mode text not null default 'vi',
  selected_grade int not null default 9,
  teacher_gender text not null default 'co',
  sound_enabled boolean not null default true,
  sound_volume numeric not null default 0.4,
  updated_at timestamptz not null default now()
);

-- 3. Bảng conversations & messages
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  grade int not null default 9,
  lang_mode text not null default 'vi',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('user', 'model')),
  content text not null,
  grade int,
  lang_mode text,
  created_at timestamptz not null default now()
);

-- 4. Bảng practice_results
create table if not exists public.practice_results (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  score numeric,
  details jsonb default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- 5. Bảng activity_log
create table if not exists public.activity_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  event_type text not null,
  summary text,
  created_at timestamptz not null default now()
);

-- 6. Bảng app_config (cài đặt toàn hệ thống, ví dụ: allow_self_register)
create table if not exists public.app_config (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Bật Row Level Security (RLS)
alter table public.profiles enable row level security;
alter table public.settings enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.practice_results enable row level security;
alter table public.activity_log enable row level security;
alter table public.app_config enable row level security;

-- Helper kiểm tra role admin
create or replace function public.is_admin()
returns boolean language sql stable security definer as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and locked = false
  );
$$;

-- RLS Policies: Học sinh chỉ đọc/ghi dữ liệu của chính mình; Admin đọc/quản lý tất cả
create policy "profiles_self_read" on public.profiles for select using (auth.uid() = id or public.is_admin());
create policy "profiles_admin_all" on public.profiles for all using (public.is_admin());

create policy "settings_self_all" on public.settings for all using (auth.uid() = user_id or public.is_admin());
create policy "conversations_self_all" on public.conversations for all using (auth.uid() = user_id or public.is_admin());
create policy "messages_self_all" on public.messages for all using (auth.uid() = user_id or public.is_admin());
create policy "practice_self_all" on public.practice_results for all using (auth.uid() = user_id or public.is_admin());
create policy "activity_self_all" on public.activity_log for all using (auth.uid() = user_id or public.is_admin());
create policy "app_config_read_all" on public.app_config for select using (true);
create policy "app_config_admin_write" on public.app_config for all using (public.is_admin());

-- ==========================================
-- BẢNG BÀI GIẢNG (lectures) & ĐỀ ÔN TẬP (practices)
-- Chỉ server dùng SUPABASE_SERVICE_ROLE_KEY mới được ghi/sửa/xóa
-- ==========================================
create table if not exists public.lectures (
  id text primary key,
  grade text not null default 'all',
  chapter text not null default '',
  title text not null,
  content jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.practices (
  id text primary key,
  grade text not null default 'all',
  chapter text not null default '',
  title text not null,
  content jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.lectures enable row level security;
alter table public.practices enable row level security;

drop policy if exists "lectures_public_read" on public.lectures;
create policy "lectures_public_read" on public.lectures for select using (true);

drop policy if exists "practices_public_read" on public.practices;
create policy "practices_public_read" on public.practices for select using (true);

-- ==========================================
-- BẢNG ĐỀ KIỂM TRA CHỐNG GIAN LẬN (exams) & LƯỢT THI (exam_attempts)
-- Đáp án chỉ lưu ở bảng exams; server dùng SUPABASE_SERVICE_ROLE_KEY để đọc/chấm.
-- ==========================================
create table if not exists public.exams (
  id text primary key,
  title text not null,
  grade integer not null check (grade between 6 and 9),
  exam_mode text not null default 'official',
  duration_minutes integer not null default 15,
  single_attempt boolean not null default false,
  one_by_one boolean not null default false,
  per_question_seconds integer not null default 0,
  no_backtrack boolean not null default false,
  max_leave_count integer not null default 2,
  closes_at bigint,
  assigned_classes text[] not null default '{}',
  class_schedules jsonb not null default '{}'::jsonb,
  scoring_structure jsonb default null,
  questions jsonb not null default '[]'::jsonb,
  teacher_comments jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.exam_attempts (
  id text primary key,
  exam_id text not null references public.exams(id) on delete cascade,
  student_id text not null,
  student_name text not null default '',
  class_name text not null default '',
  seed bigint not null,
  started_at bigint not null,
  expires_at bigint not null,
  current_question_index integer not null default 0,
  question_started_at bigint,
  submitted_at bigint,
  duration_seconds integer not null default 0,
  leave_count integer not null default 0,
  answers jsonb not null default '{}'::jsonb,
  locked_questions jsonb not null default '[]'::jsonb,
  why_wrong_cache jsonb not null default '{}'::jsonb,
  essay_grades jsonb not null default '{}'::jsonb,
  status text not null default 'in_progress' check (status in ('in_progress', 'submitted')),
  score numeric(6,2) not null default 0,
  total numeric(6,2) not null default 0,
  wrong_signature text not null default '',
  auto_submitted boolean not null default false,
  submit_reason text not null default '',
  created_at timestamptz not null default now()
);

alter table public.exams add column if not exists one_by_one boolean not null default false;
alter table public.exams add column if not exists per_question_seconds integer not null default 0;
alter table public.exams add column if not exists no_backtrack boolean not null default false;
alter table public.exams add column if not exists closes_at bigint;
alter table public.exams add column if not exists teacher_comments jsonb not null default '{}'::jsonb;
alter table public.exams add column if not exists exam_mode text not null default 'official';
alter table public.exams add column if not exists max_leave_count integer not null default 2;
alter table public.exams add column if not exists assigned_classes text[] not null default '{}';
alter table public.exams add column if not exists class_schedules jsonb not null default '{}'::jsonb;
alter table public.exams add column if not exists scoring_structure jsonb default null;
alter table public.exam_attempts add column if not exists current_question_index integer not null default 0;
alter table public.profiles add column if not exists hidden_from_roster boolean not null default false;
alter table public.exam_attempts add column if not exists question_started_at bigint;
alter table public.exam_attempts add column if not exists locked_questions jsonb not null default '[]'::jsonb;
alter table public.exam_attempts add column if not exists why_wrong_cache jsonb not null default '{}'::jsonb;
alter table public.exam_attempts add column if not exists essay_grades jsonb not null default '{}'::jsonb;
alter table public.exam_attempts add column if not exists submit_reason text not null default '';
alter table public.exam_attempts alter column score type numeric(6,2) using score::numeric(6,2);
alter table public.exam_attempts alter column total type numeric(6,2) using total::numeric(6,2);

with ranked as (
  select id, row_number() over (partition by exam_id, student_id order by started_at desc) as rn
  from public.exam_attempts
  where status = 'in_progress'
)
update public.exam_attempts
set status = 'submitted', auto_submitted = true, submit_reason = 'Đóng lượt trùng lặp'
where id in (select id from ranked where rn > 1);

create index if not exists idx_exam_attempts_student_status on public.exam_attempts (student_id, status);
create index if not exists idx_exam_attempts_exam_id on public.exam_attempts (exam_id);
create unique index if not exists idx_exam_attempts_one_active on public.exam_attempts (exam_id, student_id) where status = 'in_progress';

notify pgrst, 'reload schema';

alter table public.exams enable row level security;
alter table public.exam_attempts enable row level security;

drop policy if exists "exams_service_only" on public.exams;
create policy "exams_service_only" on public.exams for all using (public.is_admin());

drop policy if exists "exam_attempts_self_or_admin" on public.exam_attempts;
create policy "exam_attempts_self_or_admin" on public.exam_attempts for select using (auth.uid()::text = student_id or public.is_admin());

grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.exams to anon, authenticated, service_role;
grant select, insert, update, delete on public.exam_attempts to anon, authenticated, service_role;

create table if not exists public.security_counters (
  key text primary key,
  count integer not null default 0,
  window_start bigint not null default 0,
  locked_until bigint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.security_counters enable row level security;
drop policy if exists "security_counters_service_only" on public.security_counters;
create policy "security_counters_service_only" on public.security_counters for all using (public.is_admin());
grant select, insert, update, delete on public.security_counters to service_role;

notify pgrst, 'reload schema';

-- ==========================================
-- 10. BẢNG AI_REPORTS (Báo cáo & kiểm duyệt câu trả lời AI bởi giáo viên)
-- ==========================================
create table if not exists public.ai_reports (
  id text primary key,
  created_at timestamptz not null default now(),
  student_id text default '',
  student_name text not null default '',
  class_name text not null default '',
  grade text not null default '',
  lang text not null default 'vi',
  mode text not null default 'tutor',
  question_text text not null default '',
  ai_answer text not null default '',
  reason text not null default '',
  note text not null default '',
  status text not null default 'moi' check (status in ('moi', 'dung_ai_sai', 'ai_dung', 'da_sua')),
  teacher_note text not null default '',
  resolved_at timestamptz default null,
  resolved_by text default '',
  student_notified_at timestamptz default null
);

create index if not exists idx_ai_reports_status_created on public.ai_reports (status, created_at desc);
create index if not exists idx_ai_reports_student_id on public.ai_reports (student_id);
create index if not exists idx_ai_reports_class_name on public.ai_reports (class_name);

alter table public.ai_reports enable row level security;
drop policy if exists "ai_reports_service_only" on public.ai_reports;
create policy "ai_reports_service_only" on public.ai_reports for all using (public.is_admin());
grant select, insert, update, delete on public.ai_reports to service_role;

notify pgrst, 'reload schema';
-- ==========================================
-- 11. HỎI ĐÁP CỘNG ĐỒNG THEO KHỐI (bổ sung 14/12/2026)
-- ==========================================
create table if not exists public.community_messages (
  id text primary key,
  created_at timestamptz not null default now(),
  grade int not null check (grade between 6 and 9),
  parent_id text not null default '',
  author_id text not null default '',
  author_name text not null default '',
  class_name text not null default '',
  author_role text not null default 'student' check (author_role in ('student', 'admin')),
  body text not null default '',
  hidden boolean not null default false,
  hidden_reason text not null default '',
  hidden_by text not null default '',
  verified boolean not null default false,
  reporters jsonb not null default '[]'::jsonb
);

create index if not exists idx_community_grade_created on public.community_messages (grade, created_at desc);
create index if not exists idx_community_parent on public.community_messages (parent_id);

create table if not exists public.community_mutes (
  user_id text primary key,
  muted_until timestamptz not null,
  reason text not null default '',
  muted_by text not null default ''
);

alter table public.community_messages enable row level security;
alter table public.community_mutes enable row level security;
drop policy if exists "community_messages_service_only" on public.community_messages;
create policy "community_messages_service_only" on public.community_messages for all using (public.is_admin());
drop policy if exists "community_mutes_service_only" on public.community_mutes;
create policy "community_mutes_service_only" on public.community_mutes for all using (public.is_admin());
grant select, insert, update, delete on public.community_messages to service_role;
grant select, insert, update, delete on public.community_mutes to service_role;

notify pgrst, 'reload schema';

-- Bổ sung 14/12/2026: ảnh trong phòng hỏi đáp cộng đồng
alter table public.community_messages add column if not exists image_data text not null default '';
alter table public.community_messages add column if not exists has_image boolean not null default false;
notify pgrst, 'reload schema';

-- ===== 12/2026: Số lần làm tối đa cho mỗi đề + Ngân hàng câu hỏi đã duyệt =====
alter table public.exams add column if not exists max_attempts integer not null default 0;

create table if not exists public.question_bank (
  id text primary key,
  grade integer not null default 9 check (grade between 6 and 9),
  lesson text not null default '',
  q_type text not null default 'mcq',
  level text not null default '',
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists question_bank_grade_idx on public.question_bank (grade, created_at desc);
alter table public.question_bank enable row level security;
drop policy if exists question_bank_admin_all on public.question_bank;
create policy question_bank_admin_all on public.question_bank for all using (public.is_admin()) with check (public.is_admin());
grant all on public.question_bank to service_role;
notify pgrst, 'reload schema';


-- =====================================================================
-- Bộ nhớ đệm bản dịch tiếng Anh của bài giảng (dịch tự động bằng AI)
-- =====================================================================
create table if not exists public.content_translations (
  hash text primary key,
  lang text not null default 'en',
  src text not null default '',
  out_text text not null default '',
  created_at timestamptz not null default now()
);
alter table public.content_translations enable row level security;
grant all on public.content_translations to service_role;
notify pgrst, 'reload schema';
