import type {DatabaseSync} from 'node:sqlite';

export const RECORD_PROJECTION_VERSION = 8;

const projectColumns = [
  'id','parent_project_id','owner_id','title','episode_number','episode_title','brief','aspect_ratio','export_preset',
  'automation_policy','created_at','updated_at','shared_updated_at','archived_at','skill_id','skill_version','skill_hash',
  'asset_method_hash','training_job_id','has_script','shot_count','stale_shot_count','missing_video_count','has_video',
  'adopted_video_ids','draft_mode','draft_checkpoints','assets_json','shots_json','reference_frames_json',
  'asset_revision_count','ready_reference_frame_count','frame_version',
] as const;

const taskColumns = [
  'id','sequence','project_id','kind','target_type','target_id','status','submission_state','remote_id','remote_resolution',
  'queue_paused','created_at','updated_at','has_inputs','batch_id','events_json','unresolved','category',
] as const;

const batchColumns = ['id','sequence','project_id','kind','status','concurrency','task_ids_json','created_at','updated_at'] as const;

const projectSelect = `
  SELECT
    source.id,
    json_extract(source.payload,'$.parentProjectId') AS parent_project_id,
    COALESCE(json_extract(source.payload,'$.parentProjectId'),source.id) AS owner_id,
    COALESCE(json_extract(source.payload,'$.title'),'') AS title,
    json_extract(source.payload,'$.episodeNumber') AS episode_number,
    json_extract(source.payload,'$.episodeTitle') AS episode_title,
    COALESCE(substr(json_extract(source.payload,'$.brief'),1,160),'') AS brief,
    json_extract(source.payload,'$.aspectRatio') AS aspect_ratio,
    json_extract(source.payload,'$.exportPreset') AS export_preset,
    json_extract(source.payload,'$.automationPolicy') AS automation_policy,
    COALESCE(json_extract(source.payload,'$.createdAt'),'') AS created_at,
    COALESCE(json_extract(source.payload,'$.updatedAt'),'') AS updated_at,
    json_extract(source.payload,'$.sharedUpdatedAt') AS shared_updated_at,
    json_extract(source.payload,'$.archivedAt') AS archived_at,
    json_extract(source.payload,'$.skillId') AS skill_id,
    json_extract(source.payload,'$.skillVersion') AS skill_version,
    json_extract(source.payload,'$.skillHash') AS skill_hash,
    json_extract(source.payload,'$.assetMethodSnapshot.hash') AS asset_method_hash,
    json_extract(source.payload,'$.trainingJobId') AS training_job_id,
    CASE WHEN length(trim(COALESCE(json_extract(source.payload,'$.script'),'')))>0 THEN 1 ELSE 0 END AS has_script,
    COALESCE(json_array_length(source.payload,'$.shots'),0) AS shot_count,
    COALESCE((SELECT COUNT(*) FROM json_each(source.payload,'$.shots') WHERE json_extract(value,'$.stale')),0) AS stale_shot_count,
    COALESCE((SELECT COUNT(*) FROM json_each(source.payload,'$.shots') WHERE length(COALESCE(json_extract(value,'$.videoPath'),''))=0 OR length(COALESCE(json_extract(value,'$.adoptedTaskId'),''))=0),0) AS missing_video_count,
    CASE WHEN EXISTS(SELECT 1 FROM json_each(source.payload,'$.shots') WHERE length(COALESCE(json_extract(value,'$.videoPath'),''))>0) THEN 1 ELSE 0 END AS has_video,
    COALESCE((SELECT json_group_array(json_extract(value,'$.id')) FROM json_each(source.payload,'$.shots') WHERE length(COALESCE(json_extract(value,'$.videoPath'),''))>0 AND NOT COALESCE(json_extract(value,'$.stale'),0)),'[]') AS adopted_video_ids,
    CASE WHEN json_extract(source.payload,'$.automationPolicy.mode')='draft-auto' THEN 1 ELSE 0 END AS draft_mode,
    json_extract(source.payload,'$.draftCheckpoints') AS draft_checkpoints,
    json(COALESCE((SELECT json_group_array(json_object(
      'id',json_extract(asset.value,'$.id'),
      'name',COALESCE(json_extract(asset.value,'$.name'),''),
      'kind',json_extract(asset.value,'$.kind'),
      'purpose',json_extract(asset.value,'$.purpose'),
      'prompt',COALESCE(json_extract(asset.value,'$.prompt'),''),
      'parentAssetId',json_extract(asset.value,'$.parentAssetId'),
      'adoptedRevisionId',json_extract(asset.value,'$.adoptedRevisionId'),
      'draftRevisionId',json_extract(asset.value,'$.draftRevisionId'),
      'revisionIds',json(COALESCE((SELECT json_group_array(json_extract(revision.value,'$.id')) FROM json_each(asset.value,'$.revisions') AS revision),'[]')),
      'coverPath',COALESCE(
        (SELECT json_extract(revision.value,'$.imagePath') FROM json_each(asset.value,'$.revisions') AS revision WHERE json_extract(revision.value,'$.id')=json_extract(asset.value,'$.adoptedRevisionId') LIMIT 1),
        (SELECT json_extract(revision.value,'$.imagePath') FROM json_each(asset.value,'$.revisions') AS revision ORDER BY CAST(revision.key AS INTEGER) DESC LIMIT 1)
      )
    )) FROM json_each(source.payload,'$.assets') AS asset),'[]')) AS assets_json,
    json(COALESCE((SELECT json_group_array(json_object(
      'id',json_extract(value,'$.id'),
      'title',COALESCE(json_extract(value,'$.title'),''),
      'order',json_extract(value,'$.order'),
      'videoPath',json_extract(value,'$.videoPath'),
      'stale',COALESCE(json_extract(value,'$.stale'),0),
      'assetIds',json(COALESCE(json_extract(value,'$.assetIds'),'[]')),
      'sourceFrameIds',json(COALESCE(json_extract(value,'$.sourceFrameIds'),'[]'))
    )) FROM json_each(source.payload,'$.shots')),'[]')) AS shots_json,
    json(COALESCE((SELECT json_group_array(json_object(
      'id',json_extract(value,'$.id'),
      'imagePath',json_extract(value,'$.imagePath'),
      'status',json_extract(value,'$.status')
    )) FROM json_each(source.payload,'$.referenceFrames')),'[]')) AS reference_frames_json,
    COALESCE((SELECT SUM(COALESCE(json_array_length(asset.value,'$.revisions'),0)) FROM json_each(source.payload,'$.assets') AS asset),0) AS asset_revision_count,
    COALESCE((SELECT COUNT(*) FROM json_each(source.payload,'$.referenceFrames') AS frame WHERE json_extract(frame.value,'$.status')='ready' AND length(COALESCE(json_extract(frame.value,'$.imagePath'),''))>0),0) AS ready_reference_frame_count
    ,json_extract(source.payload,'$.frame.version') AS frame_version
  FROM source
`;

const taskSelect = `
  SELECT
    source.id,
    source.rowid AS sequence,
    json_extract(source.payload,'$.projectId') AS project_id,
    json_extract(source.payload,'$.kind') AS kind,
    json_extract(source.payload,'$.targetType') AS target_type,
    json_extract(source.payload,'$.targetId') AS target_id,
    json_extract(source.payload,'$.status') AS status,
    json_extract(source.payload,'$.submissionState') AS submission_state,
    json_extract(source.payload,'$.remoteId') AS remote_id,
    json_extract(source.payload,'$.remoteResolution') AS remote_resolution,
    json_extract(source.payload,'$.queuePaused') AS queue_paused,
    COALESCE(json_extract(source.payload,'$.createdAt'),'') AS created_at,
    COALESCE(json_extract(source.payload,'$.updatedAt'),'') AS updated_at,
    CASE WHEN json_type(source.payload,'$.inputImagePaths')='array' THEN 1 ELSE 0 END AS has_inputs,
    json_extract(source.payload,'$.batchId') AS batch_id,
    json(COALESCE(json_extract(source.payload,'$.events'),'[]')) AS events_json,
    CASE WHEN COALESCE(length(json_extract(source.payload,'$.remoteResolution')),0)=0 AND (
      json_extract(source.payload,'$.status')='unknown'
      OR json_extract(source.payload,'$.submissionState') IN ('unknown','submitting')
      OR (json_extract(source.payload,'$.status')='cancelled' AND (
        json_extract(source.payload,'$.submissionState')='submitted'
        OR length(COALESCE(json_extract(source.payload,'$.remoteId'),''))>0
      ))
      OR (json_extract(source.payload,'$.kind')='video'
        AND json_extract(source.payload,'$.status')='cancelled'
        AND length(COALESCE(json_extract(source.payload,'$.submissionState'),''))=0)
    ) THEN 1 ELSE 0 END AS unresolved,
    CASE
      WHEN COALESCE(length(json_extract(source.payload,'$.remoteResolution')),0)=0 AND (
        json_extract(source.payload,'$.status')='unknown'
        OR json_extract(source.payload,'$.submissionState') IN ('unknown','submitting')
        OR (json_extract(source.payload,'$.status')='cancelled' AND (
          json_extract(source.payload,'$.submissionState')='submitted'
          OR length(COALESCE(json_extract(source.payload,'$.remoteId'),''))>0
        ))
        OR (json_extract(source.payload,'$.kind')='video'
          AND json_extract(source.payload,'$.status')='cancelled'
          AND length(COALESCE(json_extract(source.payload,'$.submissionState'),''))=0)
      ) OR json_extract(source.payload,'$.status')='failed'
        OR (COALESCE(json_extract(source.payload,'$.queuePaused'),0)
          AND json_extract(source.payload,'$.status') IN ('queued','running','pending')) THEN 'attention'
      WHEN json_extract(source.payload,'$.status') IN ('queued','running','pending') THEN 'processing'
      WHEN json_extract(source.payload,'$.status')='completed' THEN 'completed'
    END AS category
  FROM source
`;

const batchSelect = `
  SELECT
    source.id,
    source.rowid AS sequence,
    json_extract(source.payload,'$.projectId') AS project_id,
    json_extract(source.payload,'$.kind') AS kind,
    json_extract(source.payload,'$.status') AS status,
    json_extract(source.payload,'$.concurrency') AS concurrency,
    json(COALESCE(json_extract(source.payload,'$.taskIds'),'[]')) AS task_ids_json,
    COALESCE(json_extract(source.payload,'$.createdAt'),'') AS created_at,
    COALESCE(json_extract(source.payload,'$.updatedAt'),'') AS updated_at
  FROM source
`;

function projectionUpsertSql(table:string, columns:readonly string[], select:string, key:string, guard='1') {
  const values = columns.join(',');
  const updates = columns.filter(column => column !== key).map(column => `${column}=excluded.${column}`).join(',');
  return `INSERT INTO ${table}(${values}) ${select} WHERE ${guard} ON CONFLICT(${key}) DO UPDATE SET ${updates};`;
}

const triggerProjectSelect = projectSelect.replace(
  'FROM source',
  `FROM (SELECT NEW.id AS id,CASE WHEN json_valid(NEW.payload) THEN NEW.payload END AS payload) AS source`,
);
const triggerTaskSelect = taskSelect.replace(
  'FROM source',
  `FROM (SELECT NEW.id AS id,NEW.rowid AS rowid,CASE WHEN json_valid(NEW.payload) THEN NEW.payload END AS payload) AS source`,
);
const triggerBatchSelect = batchSelect.replace(
  'FROM source',
  `FROM (SELECT NEW.id AS id,NEW.rowid AS rowid,CASE WHEN json_valid(NEW.payload) THEN NEW.payload END AS payload) AS source`,
);

const triggerSql = `
DROP TRIGGER IF EXISTS records_project_projection_insert;
DROP TRIGGER IF EXISTS records_project_projection_update;
DROP TRIGGER IF EXISTS records_project_projection_delete;
DROP TRIGGER IF EXISTS records_task_projection_insert;
DROP TRIGGER IF EXISTS records_task_projection_update;
DROP TRIGGER IF EXISTS records_task_projection_delete;
DROP TRIGGER IF EXISTS records_task_invalid_insert;
DROP TRIGGER IF EXISTS records_task_invalid_update;
DROP TRIGGER IF EXISTS records_task_invalid_delete;
DROP TRIGGER IF EXISTS records_batch_projection_insert;
DROP TRIGGER IF EXISTS records_batch_projection_update;
DROP TRIGGER IF EXISTS records_batch_projection_delete;

CREATE TRIGGER records_project_projection_insert AFTER INSERT ON records WHEN NEW.kind='project' AND json_valid(NEW.payload) BEGIN
  ${projectionUpsertSql('project_index',projectColumns,triggerProjectSelect,'id')}
  UPDATE project_index SET frame_workbench_json=NULL WHERE owner_id=COALESCE(CASE WHEN json_valid(NEW.payload) THEN json_extract(NEW.payload,'$.parentProjectId') END,NEW.id);
END;
CREATE TRIGGER records_project_projection_update AFTER UPDATE OF payload ON records WHEN NEW.kind='project' BEGIN
  DELETE FROM project_index WHERE id=NEW.id;
  ${projectionUpsertSql('project_index',projectColumns,triggerProjectSelect,'id','json_valid(NEW.payload)')}
  UPDATE project_index SET frame_workbench_json=NULL WHERE owner_id=COALESCE(CASE WHEN json_valid(NEW.payload) THEN json_extract(NEW.payload,'$.parentProjectId') END,NEW.id);
END;
CREATE TRIGGER records_project_projection_delete AFTER DELETE ON records WHEN OLD.kind='project' BEGIN
  DELETE FROM project_index WHERE id=OLD.id;
END;

CREATE TRIGGER records_task_projection_insert AFTER INSERT ON records WHEN NEW.kind='task' AND json_valid(NEW.payload) BEGIN
  ${projectionUpsertSql('task_index',taskColumns,triggerTaskSelect,'id')}
  UPDATE project_index SET frame_workbench_json=NULL WHERE id=json_extract(NEW.payload,'$.projectId');
END;
CREATE TRIGGER records_task_projection_update AFTER UPDATE OF payload ON records WHEN NEW.kind='task' BEGIN
  DELETE FROM task_index WHERE id=NEW.id;
  INSERT INTO task_index(${taskColumns.join(',')}) SELECT * FROM (${triggerTaskSelect}) WHERE json_valid(NEW.payload);
  UPDATE project_index SET frame_workbench_json=NULL WHERE id=CASE WHEN json_valid(NEW.payload) THEN json_extract(NEW.payload,'$.projectId') END;
END;
CREATE TRIGGER records_task_projection_delete AFTER DELETE ON records WHEN OLD.kind='task' BEGIN
  DELETE FROM task_index WHERE id=OLD.id;
  UPDATE project_index SET frame_workbench_json=NULL WHERE id=CASE WHEN json_valid(OLD.payload) THEN json_extract(OLD.payload,'$.projectId') END;
END;
CREATE TRIGGER records_task_invalid_insert AFTER INSERT ON records WHEN NEW.kind='task' AND NOT json_valid(NEW.payload) BEGIN
  INSERT OR REPLACE INTO malformed_task_index(id,sequence) VALUES(NEW.id,NEW.rowid);
END;
CREATE TRIGGER records_task_invalid_update AFTER UPDATE OF payload ON records WHEN NEW.kind='task' BEGIN
  DELETE FROM malformed_task_index WHERE id=NEW.id;
  INSERT INTO malformed_task_index(id,sequence) SELECT NEW.id,NEW.rowid WHERE NOT json_valid(NEW.payload);
END;
CREATE TRIGGER records_task_invalid_delete AFTER DELETE ON records WHEN OLD.kind='task' BEGIN
  DELETE FROM malformed_task_index WHERE id=OLD.id;
END;

CREATE TRIGGER records_batch_projection_insert AFTER INSERT ON records WHEN NEW.kind='batch' AND json_valid(NEW.payload) BEGIN
  ${projectionUpsertSql('batch_index',batchColumns,triggerBatchSelect,'id')}
END;
CREATE TRIGGER records_batch_projection_update AFTER UPDATE OF payload ON records WHEN NEW.kind='batch' BEGIN
  DELETE FROM batch_index WHERE id=NEW.id;
  ${projectionUpsertSql('batch_index',batchColumns,triggerBatchSelect,'id','json_valid(NEW.payload)')}
END;
CREATE TRIGGER records_batch_projection_delete AFTER DELETE ON records WHEN OLD.kind='batch' BEGIN
  DELETE FROM batch_index WHERE id=OLD.id;
END;
`;

/**
 * Maintain the compact data used by the home shell and queue scheduler at write time.
 * The full JSON records remain the source of truth and are still used for edits,
 * recovery, conflict checks and launching the selected task.
 */
export function installRecordProjections(database:DatabaseSync):void {
  database.exec('CREATE TABLE IF NOT EXISTS record_projection_state(version INTEGER NOT NULL);');
  const previous = database.prepare('SELECT version FROM record_projection_state LIMIT 1').get() as {version:number}|undefined;
  if(previous?.version!==RECORD_PROJECTION_VERSION){
    database.exec(`
      DROP TRIGGER IF EXISTS records_project_projection_insert;
      DROP TRIGGER IF EXISTS records_project_projection_update;
      DROP TRIGGER IF EXISTS records_project_projection_delete;
      DROP TRIGGER IF EXISTS records_task_projection_insert;
      DROP TRIGGER IF EXISTS records_task_projection_update;
      DROP TRIGGER IF EXISTS records_task_projection_delete;
      DROP TRIGGER IF EXISTS records_task_invalid_insert;
      DROP TRIGGER IF EXISTS records_task_invalid_update;
      DROP TRIGGER IF EXISTS records_task_invalid_delete;
      DROP TRIGGER IF EXISTS records_batch_projection_insert;
      DROP TRIGGER IF EXISTS records_batch_projection_update;
      DROP TRIGGER IF EXISTS records_batch_projection_delete;
      DROP TABLE IF EXISTS project_index;
      DROP TABLE IF EXISTS task_index;
      DROP TABLE IF EXISTS malformed_task_index;
      DROP TABLE IF EXISTS batch_index;
      DELETE FROM record_projection_state;
    `);
  }
  database.exec(`
    CREATE TABLE IF NOT EXISTS project_index(
      id TEXT PRIMARY KEY,parent_project_id TEXT,owner_id TEXT NOT NULL,title TEXT NOT NULL,
      episode_number INTEGER,episode_title TEXT,brief TEXT NOT NULL,aspect_ratio TEXT,export_preset TEXT,
      automation_policy TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,shared_updated_at TEXT,archived_at TEXT,
      skill_id TEXT,skill_version TEXT,skill_hash TEXT,asset_method_hash TEXT,training_job_id TEXT,
      has_script INTEGER NOT NULL,shot_count INTEGER NOT NULL,stale_shot_count INTEGER NOT NULL,
      missing_video_count INTEGER NOT NULL,has_video INTEGER NOT NULL,adopted_video_ids TEXT NOT NULL,
      draft_mode INTEGER NOT NULL,draft_checkpoints TEXT,assets_json TEXT NOT NULL,shots_json TEXT NOT NULL,
      reference_frames_json TEXT NOT NULL,asset_revision_count INTEGER NOT NULL,ready_reference_frame_count INTEGER NOT NULL
      ,frame_version INTEGER,frame_workbench_json TEXT
    );
    CREATE TABLE IF NOT EXISTS task_index(
      id TEXT PRIMARY KEY,sequence INTEGER NOT NULL,project_id TEXT,kind TEXT,target_type TEXT,target_id TEXT,
      status TEXT,submission_state TEXT,remote_id TEXT,remote_resolution TEXT,queue_paused INTEGER,
      created_at TEXT NOT NULL,updated_at TEXT NOT NULL,has_inputs INTEGER NOT NULL,batch_id TEXT,events_json TEXT NOT NULL,
      unresolved INTEGER NOT NULL,category TEXT
    );
    CREATE TABLE IF NOT EXISTS malformed_task_index(id TEXT PRIMARY KEY,sequence INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS batch_index(
      id TEXT PRIMARY KEY,sequence INTEGER NOT NULL,project_id TEXT,kind TEXT,status TEXT,concurrency INTEGER,
      task_ids_json TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS project_index_owner ON project_index(owner_id);
    CREATE INDEX IF NOT EXISTS project_index_updated ON project_index(updated_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS project_index_archived ON project_index(archived_at,owner_id);
    CREATE INDEX IF NOT EXISTS task_index_status ON task_index(status,updated_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS task_index_project ON task_index(project_id,created_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS task_index_batch ON task_index(batch_id);
    CREATE INDEX IF NOT EXISTS task_index_category ON task_index(category,updated_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS batch_index_status ON batch_index(status,project_id);
  `);
  if(previous?.version===RECORD_PROJECTION_VERSION)return;
  database.exec(triggerSql);
  database.exec(`
    INSERT INTO project_index(${projectColumns.join(',')})
      ${projectSelect.replace('FROM source','FROM (SELECT id,payload FROM records WHERE kind=\'project\' AND json_valid(payload)) AS source')};
    INSERT INTO task_index(${taskColumns.join(',')})
      ${taskSelect.replace('FROM source','FROM (SELECT id,rowid,payload FROM records WHERE kind=\'task\' AND json_valid(payload)) AS source')};
    INSERT INTO malformed_task_index(id,sequence)
      SELECT id,rowid FROM records WHERE kind='task' AND NOT json_valid(payload);
    INSERT INTO batch_index(${batchColumns.join(',')})
      ${batchSelect.replace('FROM source','FROM (SELECT id,rowid,payload FROM records WHERE kind=\'batch\' AND json_valid(payload)) AS source')};
    INSERT INTO record_projection_state(version) VALUES(${RECORD_PROJECTION_VERSION});
  `);
}
