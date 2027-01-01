import { useState } from 'react'
import { Link } from 'react-router-dom'
import BirthdayPrompt from '../components/BirthdayPrompt'
import Birthdays from '../components/Birthdays'
import Composer from '../components/Composer'
import PokeNotices from '../components/PokeNotices'
import PushPrompt from '../components/PushPrompt'
import PostList from '../components/PostList'
import Suggestions from '../components/Suggestions'
import { useSession } from '../lib/session'

export default function FeedPage() {
  const { friends } = useSession()
  const [version, setVersion] = useState(0)

  return (
    <>
      <PokeNotices />
      <Birthdays />
      <PushPrompt />
      <BirthdayPrompt />
      <Composer onPosted={() => setVersion((v) => v + 1)} />
      <Suggestions limit={3} />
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
