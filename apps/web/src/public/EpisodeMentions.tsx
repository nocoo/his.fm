import type { Mention } from '../shared/mentions';

export function EpisodeMentions({ mentions }: { mentions: Mention[] }) {
  if (!mentions.length) return null;
  return (
    <details className="episode-mentions-disclosure">
      <summary>
        本期提到<span>{mentions.length} 个来源</span>
      </summary>
      <section className="episode-mentions" aria-label="本期提到">
        <ul>
          {mentions.map((m) => {
            const desc = m.description.trim();
            return (
              <li key={`${m.name}\u0000${m.description}\u0000${m.url ?? ''}`}>
                {m.url ? (
                  <a href={m.url} target="_blank" rel="noopener noreferrer">
                    {m.name}
                  </a>
                ) : (
                  <strong>{m.name}</strong>
                )}
                {desc && desc !== m.name.trim() && <span>{desc}</span>}
              </li>
            );
          })}
        </ul>
      </section>
    </details>
  );
}
