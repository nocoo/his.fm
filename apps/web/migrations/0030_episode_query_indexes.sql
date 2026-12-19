DROP INDEX IF EXISTS episodes_public;
CREATE INDEX episodes_public ON episodes(status, published_at DESC, episode_number DESC);
DROP INDEX IF EXISTS episode_topics_episode;
DROP INDEX IF EXISTS episode_mentions_episode;
