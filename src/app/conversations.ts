/**
 * The cross-project conversation view: rooms and recent messages from every project, without taking ownership of any
 * project's forum. A row keeps the project and Source it came from, so opening it can go back to that project's own
 * conversation page and its own write side.
 */
import type { Localized } from './sources/kind.ts'

export interface ConversationProject {
  id: string
  name: string
  root: string
}

export interface ConversationRoom {
  projectId: string
  projectName: string
  sourceId: string
  sourceTitle: Localized
  room: string
  roomLabel: Localized
  messages: number
  lastAt?: string
}

export interface ConversationMessage {
  projectId: string
  projectName: string
  sourceId: string
  sourceTitle: Localized
  room: string
  roomLabel: Localized
  id: string
  actor: string
  actorName?: string
  human: boolean
  text: string
  at: string
  topic?: string
  addressed?: string
}

export interface ConversationsView {
  projects: ConversationProject[]
  rooms: ConversationRoom[]
  messages: ConversationMessage[]
  hasMore: boolean
  /** The room the message page is scoped to, when the caller named one. */
  room?: string
  projectId?: string
}
