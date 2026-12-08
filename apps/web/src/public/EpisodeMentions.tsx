import type { Mention } from '../shared/mentions';

function mentionListKey(mention: Mention) {
  return `${mention.name}\u0000${mention.description}\u0000${mention.url ?? ''}`;
}

export function EpisodeMentions({ mentions }: { mentions: Mention[] }) {
  if (!mentions.length) return null;
  return (
    <details className="episode-mentions-disclosure">
      <summary>
        本期提到<span>{mentions.length} 个来源</span>
      </summary>
      <section className="episode-mentions" aria-label="本期提到">
        <ul>
          {mentions.map((mention) => {
            const description = mention.description.trim();
            const showDescription = description.length > 0 && description !== mention.name.trim();
            return (
              <li key={mentionListKey(mention)}>
                {mention.url ? (
                  <a href={mention.url} target="_blank" rel="noopener noreferrer">
                    {mention.name}
                  </a>
                ) : (
                  <strong>{mention.name}</strong>
                )}
                {showDescription && <span>{description}</span>}
              </li>
            );
          })}
        </ul>
      </section>
    </details>
  );
}
