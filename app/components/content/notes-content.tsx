import { FileDate, FileRow, PAGE_LIST } from '@components/desktop/rows'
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

      <ul className={PAGE_LIST}>
        {notes.map((note) => (
          <FileRow
            key={note.slug}
            href={`/notes/${note.slug}`}
            title={note.title}
            description={note.description}
            column={<FileDate iso={note.dateISO} />}
            tag={note.type}
          />
        ))}
      </ul>
    </div>
  )
}
