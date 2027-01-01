import { useState } from 'react'
import { Link } from 'react-router-dom'
import Composer from '../components/Composer'
import PostList from '../components/PostList'
import { useSession } from '../lib/session'

export default function FeedPage() {
  const { friends } = useSession()
  const [version, setVersion] = useState(0)

  return (
    <>
      <Composer onPosted={() => setVersion((v) => v + 1)} />
      {/* Friends count is in the key so the feed refreshes when it changes. */}
      <PostList
        key={`${version}-${friends.length}`}
        empty={
          friends.length ? (
            'No posts yet. Write the first one.'
          ) : (
            <>
              Your feed shows posts from your friends. <Link to="/friends">Find some people</Link>{' '}
              to get started.
            </>
          )
        }
      />
    </>
  )
}
