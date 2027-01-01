import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import PostCard from '../components/PostCard'
import * as api from '../lib/api'

export default function PostPage() {
  const { id } = useParams()
  return <SinglePost key={id} id={id} />
}

function SinglePost({ id }) {
  const navigate = useNavigate()
  const [post, setPost] = useState(undefined)

  useEffect(() => {
    let current = true
    api.getPost(id).then(
      (p) => current && setPost(p),
      (e) => {
        console.error(e)
        if (current) setPost(null)
      },
    )
    return () => {
      current = false
    }
  }, [id])

  if (post === undefined) return <p className="muted">Loading…</p>
  if (post === null) {
    return (
      <p className="empty muted">
        This post isn't available. It may have been deleted, or it's only visible to the author's
        friends.
      </p>
    )
  }
  return <PostCard post={post} onDeleted={() => navigate('/')} onChanged={setPost} />
}
