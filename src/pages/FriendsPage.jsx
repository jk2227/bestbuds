import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import FriendButton from '../components/FriendButton'
import PersonRow from '../components/PersonRow'
import Suggestions from '../components/Suggestions'
import * as api from '../lib/api'
import { useSession } from '../lib/session'

export default function FriendsPage() {
  const { friends, received, sent } = useSession()
  const searching = useSearchParams()[0].has('q')
  return (
    <>
      <PeopleSearch />
      {received.length > 0 && (
        <LinkBox title={`Friend requests (${received.length})`} links={received} />
      )}
      <LinkBox
        title={`Your friends (${friends.length})`}
        links={friends}
        empty="No friends yet. Search by name above, or add someone below."
      />
      {sent.length > 0 && <LinkBox title={`Requests sent (${sent.length})`} links={sent} />}
      {!searching && <Suggestions />}
    </>
  )
}

function LinkBox({ title, links, empty }) {
  return (
    <section className="box">
      <h2 className="box-title">{title}</h2>
      <div className="box-body">
        {links.length === 0 && <p className="muted">{empty}</p>}
        {links.map(({ id, person }) => (
          <PersonRow key={id} person={person}>
            <FriendButton person={person} />
          </PersonRow>
        ))}
      </div>
    </section>
  )
}

function PeopleSearch() {
  const { me } = useSession()
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const [result, setResult] = useState(null) // { query, people } or { query, error }

  useEffect(() => {
    if (!query) return
    let current = true
    api.searchPeople(query).then(
      (people) => current && setResult({ query, people: people.filter((p) => p.id !== me.id) }),
      (error) => current && setResult({ query, error }),
    )
    return () => {
      current = false
    }
  }, [query, me.id])

  const search = (e) => {
    e.preventDefault()
    const q = new FormData(e.target).get('q').trim()
    setParams(q ? { q } : {})
  }

  const ready = query && result?.query === query
  return (
    <section className="box">
      <h1 className="box-title">Find people</h1>
      <div className="box-body">
        <form className="search" onSubmit={search}>
          <input
            key={query}
            name="q"
            type="search"
            defaultValue={query}
            placeholder="Search by name"
            aria-label="Search by name"
          />
          <button>Search</button>
        </form>
        {query && !ready && <p className="muted">Searching…</p>}
        {ready && result.error && <p className="error">{result.error.message}</p>}
        {ready && result.people?.length === 0 && (
          <p className="muted">
            Nobody called "{query}" here yet. People show up after they sign in once.
          </p>
        )}
        {ready &&
          result.people?.map((person) => (
            <PersonRow key={person.id} person={person}>
              <FriendButton person={person} />
            </PersonRow>
          ))}
      </div>
    </section>
  )
}
