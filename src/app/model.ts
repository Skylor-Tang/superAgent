/**
 * What a model call's failure means, in one line a person can act on.
 *
 * The SDK already knows more than the caller does — a status, whether the connection was the problem, whether the key was
 * refused — so the job here is only to keep that knowledge and drop the noise. Health shows this line, and a Ticket's
 * failed report shows it too, so it has to be short enough to read in a table.
 */
import { APIConnectionError, APIError } from 'openai'

/** The longest a failure line may be; provider errors sometimes carry a whole JSON body. */
const MAX = 300

const cut = (text: string): string => text.length <= MAX ? text : `${text.slice(0, MAX - 1)}…`

/** A short guess at what a status means, so the line reads as advice rather than as a number. */
const hintFor = (status: number): string => {
  if (status === 401 || status === 403) return '，密钥可能无效'
  if (status === 404) return '，模型名或地址可能不对'
  if (status === 429) return '，被限流了'
  if (status >= 500) return '，对方服务出错'
  return ''
}

/** A failure from one model call, named by what was being asked for. */
export const modelCallError = (error: unknown, what: string): Error => {
  if (error instanceof APIConnectionError) {
    return new Error(`${what}失败：连不上模型服务（${cut(error.message)}）`)
  }
  if (error instanceof APIError) {
    const status = error.status ?? 0
    return new Error(`${what}失败（${status || '无状态'}${hintFor(status)}）：${cut(error.message)}`)
  }
  return new Error(`${what}失败：${cut(error instanceof Error ? error.message : String(error))}`)
}
