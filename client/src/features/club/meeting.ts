import type { ClubMeeting } from '@bookorbit/types'

export function meetingTime(value: string) {
  return new Date(value).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

function utc(date: Date) {
  return date.toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z'
}

export function calendarFile(meeting: ClubMeeting) {
  const start = utc(new Date(meeting.startsAt))
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Enve Library//Book Clubs//EN',
    'BEGIN:VEVENT',
    'UID:club-' + meeting.id + '-' + start + '@enve-library',
    'DTSTAMP:' + utc(new Date()),
    'DTSTART:' + start,
    'DURATION:PT1H',
    'SUMMARY:Book club meeting',
    'DESCRIPTION:Enve Library reading checkpoint ' + meeting.checkpoint + '%',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}
