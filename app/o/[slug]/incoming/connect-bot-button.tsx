'use client'

// Points the Telegram bot at Sala. Safe to press again: it sets the same
// webhook. The function behind it refuses anyone but an Org admin.

import { Send } from 'lucide-react'
import { BUTTON, Notice, useFormAction } from '@/components/form'
import { connectBot } from './actions'

export function ConnectBotButton({ slug }: { slug: string }) {
  const [result, action, pending] = useFormAction(connectBot, 'Connecting the bot')
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="slug" value={slug} />
      <button type="submit" disabled={pending} className={`${BUTTON} inline-flex items-center gap-1.5`}>
        <Send size={14} aria-hidden />
        {pending ? 'Connecting…' : 'Connect the Telegram bot'}
      </button>
      <Notice result={result} />
    </form>
  )
}
