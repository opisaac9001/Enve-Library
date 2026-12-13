import { computed, ref } from 'vue'
import { useAuth } from '@/features/auth/composables/useAuth'
import { api } from '@/lib/api'

export function useAnnualGoals() {
  const { user, me } = useAuth()
  const accountId = user.value?.id
  const goals = computed(() => user.value?.settings.yearlyReadingGoals ?? {})
  const fallback = computed(() => user.value?.settings.dashboardConfig?.readingGoal)
  const saving = ref(false)
  const error = ref('')

  async function save(changes: Record<string, number | null>) {
    if (!accountId || user.value?.id !== accountId || saving.value) return false
    saving.value = true
    error.value = ''
    const yearlyReadingGoals = { ...goals.value }
    for (const [year, count] of Object.entries(changes)) {
      if (count == null) delete yearlyReadingGoals[year]
      else yearlyReadingGoals[year] = count
    }
    try {
      const response = await api('/api/v1/users/me/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, expectedYearlyGoals: goals.value, settings: { yearlyReadingGoals } }),
      })
      if (response.status === 409) {
        await me()
        error.value = 'Your account or goals changed. Review the new values before saving again.'
        return false
      }
      if (!response.ok) throw new Error()
      await me()
      return true
    } catch {
      error.value = 'Could not confirm your goals. Refresh the page to check your changes.'
      return false
    } finally {
      saving.value = false
    }
  }
  return { goals, fallback, saving, error, save }
}
