# What differs between the two web apps

- **Server page**: the app your own server serves (`HearthShelf/src`, at `da87466`).
- **Hosted app**: app.hearthshelf.com (`HearthShelf-WebApp/src`, at `360293a`).

This comes from reading both apps' committed code, not from clicking through
them. Uncommitted work in the hosted app is not included. Differences too small
to notice, such as reworded help text, are left out unless they are part of a
pattern.

## The short version

- The two apps share 188 files. 30 are identical.
- The hosted app is ahead almost everywhere: menus, library, player, book clubs,
  stats, users.
- The server page has about 30 things the hosted app lacks. They are in
  [the first list](#1-only-on-the-server-page), because they would be lost if the
  server page simply switched to the hosted app's code.
- Some differences are bugs. They are in [their own list](#5-bugs-found-on-the-way).

## 1. Only on the server page

### Server admin
| What | Note |
| --- | --- |
| Logs | Both AudiobookShelf and HearthShelf logs, with download |
| Import & Merge | Bring in another server, recover users from a backup, re-link moved files |
| Connected Apps for every user | The hosted app shows only your own connected apps |
| Change another user's photo | |
| Let clubs use AI for next-book picks | On/off switch |
| Show or hide the "HearthShelf accounts" button on the sign-in page | |
| Audplexus sync health | "In sync", "N books need attention", last synced |
| Sign-in page and first-time setup | Belongs only here |

### Listening and settings
| What | Note |
| --- | --- |
| Rules for when a book counts as finished | Skip end credits, credits length, grace period, finished at a percentage |
| Download my data | JSON, or a CSV of finished books |
| Timestamped notes from the player | Public or private, outside a club |
| The book's star rating shown in the player | |
| Bookmarks and Queue buttons on the bottom player bar | |
| Remove your own photo | The hosted app offers this only in one special case |
| A shortcut on Stats to hide yourself from the leaderboard | The setting itself is in both |
| Resume from an old listening session | The History page's play button goes to where that session started |

### Books and library
| What | Note |
| --- | --- |
| Right-click menu on every book | The hosted app has it only on two Home shelves and series pages |
| Add to list button | On book tiles, the book page and the player |
| Remove a book from the library without deleting its files | The hosted app can only delete the files too |
| Edit a playlist's name and description, or a collection's description | |
| Real covers on collection cards | The hosted app shows a folder icon |
| Progress and finished marks on books inside a collection | |
| "Files missing" warning on series pages | |
| Emoji reactions on book notes, and a check before deleting a note | |

### Discovery and clubs
| What | Note |
| --- | --- |
| "Your requests in progress" shelf on Home | |
| Watch an author, to request new books automatically | The hosted app has the code but no button |
| Queue an upcoming book when it arrives | |
| Cancelled tab on Requests | |
| Next-book recommendations for a club's owner | |

## 2. Only in the hosted app

### Menus and the whole app
| What | Note |
| --- | --- |
| Collapse the left menu to icons | |
| Hide menu items you don't use | Right-click an item; it moves under "More" |
| Open menu items in a new tab | Server page menu items are not real links |
| Book clubs in the menu | |
| "Update available" banner | Tells you when your server is out of date |
| Car mode and display size | For car screens |
| Search inside Settings | |
| A web address for each settings section | |

### Library and books
| What | Note |
| --- | --- |
| Filter panel down the left side | The server page uses drop-down menus |
| Series filters | Finished, missing books, complete, more coming, following |
| Hidden and not-hidden filters | |
| List view, cover size and full width for series, authors and narrators | Server page: books only |
| Merge authors; edit an author's bio, photo and ASIN | |
| Narrator photos | |
| "When did you finish this?" when marking a book finished | The server page always uses today |
| Share a book with a public link | The server page copies the page's address |
| Bookmarks on the book page | The server page says "coming soon" |
| Remove a book from a collection | |
| Add a podcast | The server page says "coming soon" |
| Combine every library on Home | On the server page the setting changes only the subtitle |

### Player and reader
| What | Note |
| --- | --- |
| Listening is saved when the connection drops, and sent later | |
| Opening the player brings up your last book | The server page says "Nothing playing" |
| Checks for a newer spot from another device before resuming | After five minutes paused |
| Drag the progress bar | Server page: click only |
| "Jump to furthest" after going back | |
| Double-tap beside the cover to skip, on phones | |
| Full player in Home's top card | |
| Two-page spread, mouse wheel and swipe in the reader | |

### Clubs and stats
| What | Note |
| --- | --- |
| Club pages | Browse, join, create, invite, leave, archive, manage the reading list |
| Club comments | Mentions, spoiler flag, edit, delete |
| Yearly reading goal | |
| Compare yourself with the server average or another user | |
| Highlights, day streak, by-month chart, full-year heatmap | |
| Full listening history | The server page stops at the latest 100 sessions |

### Server admin
| What | Note |
| --- | --- |
| Pending invites on the Users page | Copy, resend, cancel |
| Change permissions for several users at once | |
| A user's stats, finished books and recent sessions | |
| Who is online now | |
| Protection from disabling your own account | On the server page, one click disables anyone, you included |
| Recover a disabled admin | |
| Delete a listening session | |
| Check that a folder exists before adding a library | |
| Change your mind about anonymous usage stats | The server page asks only during setup |
| Reset the connection secret | |

### Belongs only in the hosted app
My servers, account switching, passkeys and two-factor, phone QR sign-in,
invite pages, subscription, developer pages, app store, platform admin.

## 3. In both, but different

### Menus and search
| | Server page | Hosted app |
| --- | --- | --- |
| Search box text | "Search (library name)…" | "Search your library" |
| While typing | Drop-down with matching books, series, authors, narrators | Nothing until you press Enter |
| After leaving results | The box clears | The text stays |
| Clicking an author or narrator in results | Nothing happens | Opens them |
| Menu order | Shelves, Insights, then QuestGiver, Discover, Upcoming and Requests with no heading | Shelves, Find, Community, Insights |
| Settings opens | `/settings`, with a second, near-copy account page at `/account` | `/account` |
| Under your name | The web address | The server's name |
| Your name's menu | Account settings, Your stats, Server & admin, Log out | Account switcher |
| Phone tabs | Home, Library, Now playing, Discover, More | Home, Library, Now playing, More |
| Advanced Options, in Server | Top right of each section | Bottom of the left menu |
| Upload button | Everyone sees it | Only people allowed to upload |

### Look and spacing
| | Server page | Hosted app |
| --- | --- | --- |
| Text size | Many sizes end in half a pixel (12.5, 13.5, 14.5) | Rounded up to whole pixels (13, 14, 15) |
| Bottom player bar | 84px tall | 100px tall |
| Player progress bar | 6px tall | 30px touch area |
| Text on accent-colored buttons | White | Dark |
| Faint text | Darker, harder to read | Lighter |
| Default cover style | Cards | Floating |

About 270 of the roughly 1,970 shared style rules differ. The hosted app has
about 1,170 more of its own. The basic page margins and menu row spacing are the
same in both, so most of the "off" feeling comes from text size, the player bar
and pages that are laid out differently.

### Settings names and places
| Server page | Hosted app |
| --- | --- |
| Scrubber | Progress bar |
| Fast-forward / Rewind | Skip forward / Skip back |
| Hide player bar | Hide mini player |
| Chapter barrier (under Playback) | Stay within the chapter (under Sleep timer) |
| Hearth background (under Appearance) | Hearth background (under Playback) |
| Use shared settings (under Appearance) | Use shared settings (under Account) |
| Unified home (under Home & community) | "Show all at once" in the library switcher |
| 8 sections | 18 sections |

### How things behave
| | Server page | Hosted app |
| --- | --- | --- |
| Edit button on a book | Everyone sees it | Only people allowed to edit |
| Start or Resume on a book | Stays on the page | Opens the player |
| Clicking a narrator in the library | Shows all books | Shows that narrator's books |
| Book notes | Below the tabs | A tab of their own |
| Reset progress | Happens at once | Asks first |
| Cleaning up duplicate books | Asks first | Happens at once |
| Sleep timer fade | Fades after the time is up | Fades during the last seconds |
| Goodreads import | Full page, with "accept all" | Pop-up, with hand matching and a progress bar |

## 4. The same in both

Tasks, Server Stats, Metadata Utils, Notification settings for the server, RSS
Feeds, Queue and Series Debugger, QuestGiver, Upcoming list, Finished books,
Upload, podcast download queue, Year in review, and the two plugins' settings
apart from small wording differences.

## 5. Bugs found on the way

All fixed on 2026-12-30.

### Server page
- Opening a book from someone's profile goes to a page that doesn't exist.
- On a phone, club chat and notes never appear in the player, so opening a club
  leads nowhere.
- Tapping a club message pop-up does nothing visible unless you are already in
  the player.
- After a failed sync it says "your position is saved locally". I found nothing
  that saves it.
- "Open RSS feed" and "Download" in a collection's menu do nothing.
- "Chapter barrier" says it stops at each chapter's end. It only limits how far
  the sleep timer rewinds.

### Hosted app
- Cover-glow intensity, cover glow style, cover style and card background save
  your choice but change nothing.
- Removing selected authors does nothing, but closes as if it worked.
- On a phone there is no menu entry for Discover, QuestGiver, Upcoming, Requests
  or the podcast pages.
- Typing a custom speed isn't possible from a preset: "Custom" just picks 1x.
- It can offer to request a book you already own.
- It says anonymous usage stats are "Off by default", but the server's setup
  turns them on unless you untick the box.

### Both
- A "book is now available" notification opens a page that doesn't exist.
- The automatic sleep timer setting never starts a timer.
- Podcast episodes show the wrong progress, or none.

## 6. If the two become one app

Start from the hosted app, then:

1. **Keep** sign-in, first-time setup, Logs, Import & Merge and Connected Apps as
   server-only pages.
2. **Bring over** the rest of [list 1](#1-only-on-the-server-page). The hosted app
   gains these too.
3. **Leave out** the hosted-only account pages on the server.
4. **Take the server page's version** of the search drop-down, the phone Discover
   tab, and asking before cleaning up duplicates.
5. **Fix** the hosted and shared bugs in list 5. The server-only ones mostly go
   away with the old code.
