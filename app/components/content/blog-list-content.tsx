import { PAGE_LIST, PostRow } from '@components/desktop/rows'
import { type ListEntry, POPULAR_SLUGS } from '@lib/types'

const renderPost = (post: ListEntry) => (
  <PostRow
    key={post.slug}
    post={post}
    heading="h3"
    description={post.excerpt}
  />
)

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

      {popularPosts.length > 0 && (
        <section className="mb-10">
          <h2 className="text-sm font-mono text-(--gray) mb-2">popular/</h2>
          <ul className={PAGE_LIST}>{popularPosts.map(renderPost)}</ul>
        </section>
      )}

      <section>
        <h2 className="text-sm font-mono text-(--gray) mb-2">all/</h2>
        <ul className={PAGE_LIST}>{posts.map(renderPost)}</ul>
      </section>
    </div>
  )
}
