/** Why a plugin could not do a book, in words for the admin. */
const FAILED_REASONS: Record<string, string> = {
  no_match: 'The ebook and the recording are not the same text',
  language: 'Only English books work for now',
  ebook: 'The ebook could not be opened (it may be copy-protected)',
  audio: 'The audio files could not be read',
  no_speech: 'Hardly any speech was heard in the recording',
  loose_file: 'The audiobook needs a folder of its own to put the ebook in',
  not_writable: "The ebook could not be saved in the book's folder",
  not_shown: 'The ebook was saved, but AudiobookShelf has not picked it up',
  error: 'Something went wrong while working on it',
}

export const pluginFailure = (reason: string | null) =>
  FAILED_REASONS[reason ?? 'error'] ?? FAILED_REASONS.error
