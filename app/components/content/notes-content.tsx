import { byYear, Folder, PostRow } from '@components/desktop/rows'
import type { Note } from '@framework/shared/types'

export function NotesContent({ notes }: { notes: Note[] }) {
  return (
    <div className="max-w-3xl">
      <h1
        className="text-3xl font-mono font-bold mb-8"
        style={{ color: 'var(--article-color)' }}
      >
        notes/
      </h1>

      {byYear(notes).map(([year, entries]) => (
        <Folder key={year} name={year}>
          {entries.map((note) => (
            <PostRow
              key={note.slug}
              post={note}
              description={note.description}
              inYear
            />
          ))}
        </Folder>
      ))}
    </div>
  )
}
