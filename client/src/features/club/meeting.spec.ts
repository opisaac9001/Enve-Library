import { describe, it, expect } from 'vitest'
import { calendarFile } from './meeting'

describe('Club calendar export', () => {
  it('writes an hour in UTC without including member information', () => {
    const file = calendarFile({ id: 312, checkpoint: 75, startsAt: '2027-01-10T18:30:00-08:00', going: 1234, attending: true })
    expect(file).toContain('DTSTART:20270111T023000Z\r\nDURATION:PT1H\r\n')
    expect(file).toContain('SUMMARY:Book club meeting\r\n')
    expect(file).toContain('75%')
    expect(file).not.toContain('1234')
    expect(file).toMatch(/END:VCALENDAR\r\n$/)
  })
})
