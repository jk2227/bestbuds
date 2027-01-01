import { useCallback, useEffect, useState } from 'react'
import * as api from '../lib/api'
import PostCard from './PostCard'

export default function PostList({ profileId, empty }) {
  const [posts, setPosts] = useState(null)
  const [hasMore, setHasMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const loadMore = useCallback(
    async (before, isCurrent = () => true) => {
      setBusy(true)
      setError(null)
      try {
        const page = await api.listPosts({ profileId, before })
        if (!isCurrent()) return
        setPosts((old) => (before ? [...old, ...page] : page))
        setHasMore(page.length === api.PAGE_SIZE)
      } catch (e) {
        console.error(e)
        if (isCurrent()) setError(e)
      }
      if (isCurrent()) setBusy(false)
    },
    [profileId],
  )

  useEffect(() => {
    let current = true
    loadMore(undefined, () => current)
    return () => {
      current = false
    }
  }, [loadMore])

  const last = posts?.at(-1)
  return (
    <>
      {posts?.map((post) => (
        <PostCard
          key={post.id}
          post={post}
          onDeleted={() => setPosts((list) => list.filter((p) => p.id !== post.id))}
          onChanged={(update) =>
            setPosts((list) => list.map((p) => (p.id === post.id ? update(p) : p)))
          }
        />
      ))}
      {posts?.length === 0 && !error && <p className="empty muted">{empty}</p>}
      {busy && <p className="muted">Loading posts…</p>}
      {error && (
        <p className="error">
          Couldn't load posts: {error.message}{' '}
          <button onClick={() => loadMore(last?.created_at)}>Try again</button>
        </p>
      )}
      {hasMore && !busy && !error && (
        <button onClick={() => loadMore(last?.created_at)}>Older posts</button>
      )}
    </>
  )
}
