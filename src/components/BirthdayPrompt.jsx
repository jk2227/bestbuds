import { useState } from 'react'
import { useSession } from '../lib/session'
import AddBirthday from './AddBirthday'

// Shown on the feed until you add a birthday or say not now.
export default function BirthdayPrompt() {
  const { me, myBirthday } = useSession()
  const key = `bestbuds_no_birthday_${me.id}`
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(key) !== null)
  if (myBirthday !== null || dismissed) return null

  return (
    <section className="box">
      <h2 className="box-title">When's your birthday?</h2>
      <div className="box-body">
        <p>Add it and your friends will get a heads-up that week. No year needed.</p>
        <span className="actions">
          <AddBirthday>Add my birthday</AddBirthday>
          <button
            onClick={() => {
              localStorage.setItem(key, '1')
              setDismissed(true)
            }}
          >
            Not now
          </button>
        </span>
      </div>
    </section>
  )
}
