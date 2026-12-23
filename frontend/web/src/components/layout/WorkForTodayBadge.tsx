import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/hooks/useAuth'
import { supabase } from '@/lib/supabaseClient'

/** The menu entry that carries the number. */
export const WORK_TODAY_PATH = '/bis/daily-work'

/** The number beside Daily Work in the menu: the BIS work of the signed-in person that is due today. */
export function WorkForTodayBadge() {
  const { user, profileName } = useAuth()
  const person = profileName.trim()
  const { data: count = 0 } = useQuery({
    queryKey: ['bis-work-for-today', user?.id, person],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('bis_work_for_today', { p_person: person })
      if (error) throw error
      return Number(data) || 0
    },
    enabled: Boolean(user?.id && person),
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: false,
  })
  if (!count) return null
  return (
    <span className="ml-auto shrink-0 rounded-full bg-red-600 px-1.5 text-[11px] font-bold leading-[18px] tabular-nums text-white" title="Your Work for Today">
      {count > 99 ? '99+' : count}
      <span className="sr-only"> Due Today</span>
    </span>
  )
}
