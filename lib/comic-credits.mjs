export const comicRoles = {
  pencillers: 'Pencillers', inkers: 'Inkers', colorists: 'Colorists', letterers: 'Letterers',
  coverArtists: 'Cover artists', editors: 'Editors', translators: 'Translators',
}

export const comicFacets = Object.fromEntries(Object.keys(comicRoles).map(key => [key.slice(0, -1).toLowerCase(), key]))

const bookRoles = { editors: 'Editors', translators: 'Translators', illustrators: 'Illustrators', coverArtists: 'Cover artists' }
export const creditRoles = { ...comicRoles, ...bookRoles }
export const creditFacets = { ...comicFacets, illustrator: 'illustrators' }
export const rolesFor = type => type === 'CBX' ? comicRoles : bookRoles

export function contributorCredits(metadata, roles = comicRoles) {
  return Object.fromEntries(Object.keys(roles)
    .filter(key => Array.isArray(metadata[key]) && metadata[key].length)
    .map(key => [key, metadata[key]]))
}
