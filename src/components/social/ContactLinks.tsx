import { contactAction, CONTACT_ICONS, CONTACT_LABELS, type HSContactLink } from '@hearthshelf/core'
import { Icon } from '@/components/common/Icon'
import { useToast } from '@/hooks/useToast'

/**
 * "Find me elsewhere": the handles a listener chose to show on this server, set
 * on their HearthShelf account. Each chip opens the matching site. Discord can't
 * open a profile from a username, so without a saved user id the chip copies the
 * name and opens Discord, saying so.
 */
export function ContactLinks({ links }: { links: HSContactLink[] }) {
  const { toast, show } = useToast()
  if (!links.length) return null
  return (
    <div className="contact-links" aria-label="Find me elsewhere">
      {links.map((link) => {
        const action = contactAction(link)
        return (
          <a
            key={`${link.kind}|${link.value}`}
            className="contact-chip"
            href={action.href}
            target={link.kind === 'email' ? undefined : '_blank'}
            rel="noreferrer noopener"
            title={`${CONTACT_LABELS[link.kind]}: ${action.display}`}
            onClick={() => {
              if (!action.copy) return
              navigator.clipboard?.writeText(action.copy).then(
                () => show(action.hint || 'Copied'),
                () => show(`${CONTACT_LABELS[link.kind]}: ${action.copy}`),
              )
            }}
          >
            <Icon name={CONTACT_ICONS[link.kind]} />
            <span className="contact-chip-kind">{CONTACT_LABELS[link.kind]}</span>
            <span className="contact-chip-value">{action.display}</span>
          </a>
        )
      })}
      {toast && (
        <div className="p-toast">
          <Icon name="check_circle" fill /> {toast}
        </div>
      )}
    </div>
  )
}
