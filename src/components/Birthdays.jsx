import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import * as api from '../lib/api'
import { daysUntil } from '../lib/birthdays'
import { useSession } from '../lib/session'
import Avatar from './Avatar'

const DAYS_AHEAD = 7

const when = (days) =>
  days === 0
    ? 'today!'
    : days === 1
      ? 'tomorrow'
      : `on ${new Date(Date.now() + days * 86_400_000).toLocaleString(undefined, { weekday: 'long' })}`

// Friends' birthdays this week, and yours on the day.
export default function Birthdays() {
  const { me } = useSession()
  const [birthdays, setBirthdays] = useState([])

  useEffect(() => {
    let current = true
    api.listBirthdays().then((list) => current && setBirthdays(list), console.error)
    return () => {
      current = false
    }
  }, [])

  const soon = birthdays
    .map((b) => ({ person: b.person, days: daysUntil(b) }))
    .filter(({ person, days }) => (person.id === me.id ? days === 0 : days <= DAYS_AHEAD))
    .sort((a, b) => a.days - b.days)
  if (soon.length === 0) return null

  return (
    <section className="box">
      <h2 className="box-title">Birthdays</h2>
      <div className="box-body">
        {soon.map(({ person, days }) => (
          <div className="person-row" key={person.id}>
            <Avatar person={person} />
            <span className="person-name">
              {person.id === me.id ? (
                `Happy birthday, ${me.name.split(' ')[0]}!`
              ) : (
                <>
                  <Link to={`/people/${person.id}`}>{person.name}</Link>'s birthday is {when(days)}
                </>
              )}
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}
