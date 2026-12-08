-- Run this whole file once in Supabase: SQL Editor > New query > Run

create table profiles(
  id uuid primary key references auth.users on delete cascade,
  email text, full_name text, role text not null default 'student' check (role in ('student','admin')),
  created_at timestamptz default now());

create table assessments(
  id uuid primary key default gen_random_uuid(),
  title text not null, subject text not null default 'Other', description text,
  pass_mark numeric not null default 70, time_limit_min int not null default 15,
  question_count int not null default 15, active boolean not null default true,
  auto_assign boolean not null default true, created_at timestamptz default now());

create table questions(
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null references assessments on delete cascade,
  text text not null, options jsonb not null, correct_index int not null check (correct_index between 0 and 3),
  explanation text, created_at timestamptz default now());

create table assignments(
  student_id uuid references profiles on delete cascade,
  assessment_id uuid references assessments on delete cascade,
  primary key (student_id, assessment_id));

create table attempts(
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references profiles on delete cascade,
  assessment_id uuid not null references assessments on delete cascade,
  question_ids uuid[] not null, answers jsonb, total int not null,
  score int, percent numeric(5,1), passed boolean,
  started_at timestamptz default now(), submitted_at timestamptz);

-- Helper: is the current user an administrator?
create function is_admin() returns boolean language sql stable security definer set search_path=public as
$$ select exists(select 1 from profiles where id=auth.uid() and role='admin') $$;

-- New sign-up -> profile row + auto-assign active assessments
create function handle_new_user() returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into profiles(id,email,full_name)
    values(new.id,new.email,coalesce(new.raw_user_meta_data->>'full_name',split_part(new.email,'@',1)));
  insert into assignments(student_id,assessment_id) select new.id,id from assessments where active and auto_assign;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();

-- Row level security
alter table profiles enable row level security;
alter table assessments enable row level security;
alter table questions enable row level security;
alter table assignments enable row level security;
alter table attempts enable row level security;

create policy p_sel on profiles for select using (id=auth.uid() or is_admin());
create policy p_upd on profiles for update using (is_admin());
create policy a_sel on assessments for select using (is_admin() or exists(select 1 from assignments s where s.assessment_id=id and s.student_id=auth.uid()));
create policy a_all on assessments for all using (is_admin()) with check (is_admin());
create policy q_all on questions for all using (is_admin()) with check (is_admin());   -- students never read questions directly
create policy s_sel on assignments for select using (student_id=auth.uid() or is_admin());
create policy s_all on assignments for all using (is_admin()) with check (is_admin());
create policy t_sel on attempts for select using (student_id=auth.uid() or is_admin());

-- Student reads the review of a submitted attempt (includes correct answers)
create function get_review(p_attempt uuid) returns json language plpgsql security definer set search_path=public as $$
declare ar attempts; a assessments;
begin
  select * into ar from attempts where id=p_attempt and (student_id=auth.uid() or is_admin());
  if not found or ar.submitted_at is null then raise exception 'Review not available'; end if;
  select * into a from assessments where id=ar.assessment_id;
  return json_build_object('title',a.title,'score',ar.score,'total',ar.total,'percent',ar.percent,'passed',ar.passed,
    'pass_mark',a.pass_mark,'submitted_at',ar.submitted_at,
    'review',(select json_agg(json_build_object('text',q.text,'options',q.options,'correct_index',q.correct_index,
       'explanation',q.explanation,'chosen',(ar.answers->>q.id::text)::int) order by array_position(ar.question_ids,q.id))
       from questions q where q.id=any(ar.question_ids)));
end $$;

-- Start: picks a NEW random set of questions each time (no answers sent to the browser)
create function start_attempt(p_assessment uuid) returns json language plpgsql security definer set search_path=public as $$
declare a assessments; ids uuid[]; att uuid;
begin
  select * into a from assessments where id=p_assessment and active;
  if not found then raise exception 'Assessment not available'; end if;
  if not exists(select 1 from assignments where student_id=auth.uid() and assessment_id=p_assessment) then
    raise exception 'This assessment is not assigned to you'; end if;
  select array_agg(id) into ids from (select id from questions where assessment_id=p_assessment order by random() limit a.question_count) s;
  if ids is null then raise exception 'This assessment has no questions yet'; end if;
  insert into attempts(student_id,assessment_id,question_ids,total) values(auth.uid(),p_assessment,ids,array_length(ids,1)) returning id into att;
  return json_build_object('attempt_id',att,'title',a.title,'time_limit_min',a.time_limit_min,
    'questions',(select json_agg(json_build_object('id',q.id,'text',q.text,'options',q.options) order by array_position(ids,q.id))
                 from questions q where q.id=any(ids)));
end $$;

-- Submit: grades on the server (1 point per correct answer), once only
create function submit_attempt(p_attempt uuid, p_answers jsonb) returns json language plpgsql security definer set search_path=public as $$
declare ar attempts; a assessments; sc int:=0; qid uuid; q questions;
begin
  select * into ar from attempts where id=p_attempt and student_id=auth.uid();
  if not found then raise exception 'Attempt not found'; end if;
  if ar.submitted_at is null then
    select * into a from assessments where id=ar.assessment_id;
    foreach qid in array ar.question_ids loop
      select * into q from questions where id=qid;
      if (p_answers->>qid::text)::int = q.correct_index then sc:=sc+1; end if;
    end loop;
    update attempts set answers=p_answers, score=sc, percent=round(sc*100.0/total,1),
      passed=(sc*100.0/total>=a.pass_mark), submitted_at=now() where id=p_attempt;
  end if;
  return get_review(p_attempt);
end $$;

revoke all on function start_attempt, submit_attempt, get_review from public;
grant execute on function start_attempt, submit_attempt, get_review to authenticated;

-- Seed: Power BI assessment (15 questions; add more in the Admin dashboard to reach 50)
with a as (insert into assessments(title,subject,description,question_count)
  values('Microsoft Power BI Fundamentals','Power BI','Core Power BI concepts: modelling, DAX, Power Query and reporting.',15) returning id)
insert into questions(assessment_id,text,options,correct_index,explanation)
select a.id,v.t,v.o::jsonb,v.c,v.e from a,(values
('What is Power BI Desktop used for?','["Building reports and data models on your computer","Hosting shared dashboards company-wide","Storing raw data in the cloud","Managing user licences"]',0,'Desktop is where you connect, transform, model and design reports. Sharing happens in the Power BI service.'),
('Which language creates measures and calculated columns?','["M","SQL","DAX","Python"]',2,'DAX is the formula language for measures, calculated columns and tables. M is used in Power Query.'),
('Which tool cleans and reshapes data before it is loaded?','["Power Query Editor","Model view","DAX query view","Report view"]',0,'Power Query Editor handles transformations such as removing columns, changing types, merging and unpivoting.'),
('What does a fact table typically contain?','["Descriptive attributes such as customer names","Numeric transaction data such as sales amounts","Only dates","Report formatting rules"]',1,'Fact tables hold measurable events. Dimension tables hold descriptive attributes used to filter and group.'),
('Most common relationship between a dimension and a fact table?','["One-to-many","Many-to-many","One-to-one","Many-to-one reversed"]',0,'One dimension row (a product) relates to many fact rows (its sales).'),
('Which visual best shows a trend over time?','["Pie chart","Line chart","Treemap","Card"]',1,'A line chart connects points in sequence, making change over time clear.'),
('Calculated column vs measure?','["A measure is stored per row","A calculated column is stored per row; a measure is evaluated at query time using filter context","They are identical","Measures only exist in Power Query"]',1,'Columns are computed at refresh and stored. Measures are calculated on the fly and respond to filters.'),
('Which DAX function totals a numeric column?','["COUNT","AVERAGE","SUM","DISTINCT"]',2,'SUM(Table[Column]) adds all values. COUNT counts rows and AVERAGE gives the mean.'),
('What does a slicer do?','["Deletes rows","Lets users filter the data shown in visuals","Creates a measure","Exports to PDF"]',1,'A slicer is an on-canvas filter control for report viewers.'),
('Which DAX function changes filter context?','["CALCULATE","FORMAT","RELATED","SELECTEDVALUE"]',0,'CALCULATE evaluates an expression in a modified filter context.'),
('What is the Power BI service?','["The desktop authoring app","The online platform for publishing, sharing and collaborating","A database engine","An Excel add-in"]',1,'The service (app.powerbi.com) hosts published reports, dashboards, scheduled refresh and sharing.'),
('Import vs DirectQuery?','["Import copies data into the model; DirectQuery queries the source at run time","Import is only for Excel","DirectQuery stores data locally","No difference"]',0,'Import loads a fast in-memory snapshot. DirectQuery leaves data at the source and queries it live.'),
('Which feature lets a click in one visual filter others?','["Cross-filtering and cross-highlighting","Bookmarks","Row-level security","Dataflows"]',0,'Visuals on a page interact by default; adjust with Edit interactions.'),
('What is row-level security (RLS) for?','["Speeding up refresh","Restricting which rows each user can see","Compressing the model","Adding rows"]',1,'RLS uses roles with DAX filter rules so users only see permitted data.'),
('Which Power Query step turns columns into attribute-value rows?','["Pivot columns","Unpivot columns","Transpose table","Group by"]',1,'Unpivot converts wide data into a long format, which suits analysis better.')
) v(t,o,c,e);

-- AFTER you register your own account in the app, make yourself admin:
-- update profiles set role='admin' where email='YOUR_EMAIL_HERE';
