import { byYear, Folder, PostRow } from '@components/desktop/rows'
import { type ListEntry, POPULAR_SLUGS } from '@lib/types'

export function BlogListContent({ posts }: { posts: ListEntry[] }) {
  const popularPosts = POPULAR_SLUGS.map((slug) =>
    posts.find((p) => p.slug === slug),
  ).filter((p): p is ListEntry => p !== undefined)

  return (
    <div className="max-w-3xl">
      <h1
        className="text-3xl font-mono font-bold mb-8"
        style={{ color: 'var(--article-color)' }}
      >
        writing/
      </h1>

      <Folder name="popular">
        {popularPosts.map((post) => (
          <PostRow key={post.slug} post={post} description={post.excerpt} />
        ))}
      </Folder>

      {byYear(posts).map(([year, entries]) => (
        <Folder key={year} name={year}>
          {entries.map((post) => (
            <PostRow
              key={post.slug}
              post={post}
              description={post.excerpt}
              inYear
            />
          ))}
        </Folder>
      ))}
    </div>
  )
}
