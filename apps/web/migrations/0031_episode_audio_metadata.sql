ALTER TABLE episodes ADD COLUMN audio_size_bytes INTEGER
  CHECK (
    audio_size_bytes IS NULL
    OR (typeof(audio_size_bytes) = 'integer' AND audio_size_bytes > 0 AND audio_size_bytes <= 9007199254740991)
  );
ALTER TABLE episodes ADD COLUMN audio_mime_type TEXT
  CHECK (audio_mime_type IS NULL OR audio_mime_type IN ('audio/mpeg', 'audio/wav'));
ALTER TABLE episodes ADD COLUMN audio_meta_url TEXT;

UPDATE episodes
SET
  audio_size_bytes = (
    SELECT json_extract(p.data, '$.assets.audio.size')
    FROM productions p
    WHERE p.id = episodes.source_production_id
      AND json_type(p.data, '$.assets.audio.url') = 'text'
      AND json_extract(p.data, '$.assets.audio.url') = episodes.audio_url
      AND json_type(p.data, '$.assets.audio.size') = 'integer'
      AND json_extract(p.data, '$.assets.audio.size') > 0
      AND json_extract(p.data, '$.assets.audio.size') <= 9007199254740991
      AND json_extract(p.data, '$.assets.audio.mimeType') IN ('audio/mpeg', 'audio/wav')
  ),
  audio_mime_type = (
    SELECT json_extract(p.data, '$.assets.audio.mimeType')
    FROM productions p
    WHERE p.id = episodes.source_production_id
      AND json_type(p.data, '$.assets.audio.url') = 'text'
      AND json_extract(p.data, '$.assets.audio.url') = episodes.audio_url
      AND json_type(p.data, '$.assets.audio.size') = 'integer'
      AND json_extract(p.data, '$.assets.audio.size') > 0
      AND json_extract(p.data, '$.assets.audio.size') <= 9007199254740991
      AND json_extract(p.data, '$.assets.audio.mimeType') IN ('audio/mpeg', 'audio/wav')
  ),
  audio_meta_url = episodes.audio_url
WHERE source_production_id IS NOT NULL
  AND audio_url IS NOT NULL
  AND audio_url NOT LIKE '%/uploads/%'
  AND audio_url NOT LIKE '%/reference/voices/%'
  AND EXISTS (
    SELECT 1 FROM productions p
    WHERE p.id = episodes.source_production_id
      AND json_type(p.data, '$.assets.audio.url') = 'text'
      AND json_extract(p.data, '$.assets.audio.url') = episodes.audio_url
      AND json_type(p.data, '$.assets.audio.size') = 'integer'
      AND json_extract(p.data, '$.assets.audio.size') > 0
      AND json_extract(p.data, '$.assets.audio.size') <= 9007199254740991
      AND json_extract(p.data, '$.assets.audio.mimeType') IN ('audio/mpeg', 'audio/wav')
  );

CREATE TABLE public_cache_pending_purges (
  tag TEXT PRIMARY KEY,
  generation TEXT NOT NULL,
  failed_at TEXT NOT NULL
);
