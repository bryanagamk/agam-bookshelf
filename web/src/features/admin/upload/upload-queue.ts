import { ApiError, errorMessage } from '@/api/errors'
import type { components } from '@/api/schema'
import type { Book } from '@/features/book/book'
import type { FirstPage } from './cover'
import { Slots } from './slots'
import {
  invalidError,
  notAllowedError,
  passwordError,
  tooLargeError,
  unreadableError,
  UploadError,
} from './upload-error'

type Session = components['schemas']['UploadSession']
type Result = components['schemas']['UploadResult']

export type UploadState =
  | { step: 'waiting' }
  /** Membaca PDF dan menggambar sampulnya. */
  | { step: 'preparing' }
  | { step: 'uploading'; loaded: number }
  /** Sudah terkirim, menunggu giliran diproses server. */
  | { step: 'uploaded' }
  | { step: 'processing' }
  /** Jeda sebelum percobaan ulang otomatis. */
  | { step: 'retrying'; loaded: number; disconnected: boolean }
  | {
      step: 'done'
      book: Book
      duplicate: boolean
      withoutCover: boolean
      /** Dari mana info bukunya diambil otomatis; null bila dari PDF-nya sendiri. */
      infoSource: Result['info_source']
    }
  | { step: 'failed'; message: string; retryable: boolean }
  | { step: 'cancelled' }

export interface UploadItem {
  id: number
  name: string
  size: number
  /** Hanya untuk pengunggahnya dan admin; dipilih sebelum berkasnya. */
  isPrivate: boolean
  /** `blob:` dari halaman pertama. `undefined`: belum dibuat; `null`: tidak bisa dibuat. */
  coverUrl?: string | null
  /** Pernah gagal. Tetap `true` selama dicoba lagi, supaya barisnya tidak berpindah tempat. */
  hasFailed?: boolean
  state: UploadState
}

/** Mengapa antrean menunggu. Semuanya berlanjut sendiri. */
export type Hold = { reason: 'offline' } | { reason: 'session' } | { reason: 'limit'; until: number }

export interface UploadSnapshot {
  items: readonly UploadItem[]
  hold: Hold | null
}

export interface UploadDeps {
  readFirstPage: (file: File, signal: AbortSignal) => Promise<FirstPage>
  createUpload: (
    body: components['schemas']['UploadCreate'],
    signal: AbortSignal,
  ) => Promise<Session>
  put: (
    target: components['schemas']['PresignedPut'],
    body: Blob,
    signal: AbortSignal,
    onProgress?: (loaded: number) => void,
  ) => Promise<void>
  completeUpload: (
    uploadId: string,
    body: components['schemas']['UploadComplete'],
  ) => Promise<Result>
  /** Apakah admin yang memilih berkasnya masih yang masuk di tab ini. */
  isCurrentUser: () => boolean
  onCreated: () => void
  /** Server menolak karena user ini tidak lagi boleh mengunggah. */
  onForbidden: () => void
}

interface Job {
  id: number
  file: File
  isPrivate: boolean
  abort: AbortController
  /** `undefined`: belum dibuat. */
  firstPage?: FirstPage
  /** Ada bila PDF-nya sudah terkirim. */
  uploadId?: string
}

const PARALLEL_UPLOADS = 3
/** Jeda sebelum setiap percobaan ulang otomatis. */
const RETRY_DELAYS_MS = [2_000, 6_000, 15_000]
const DEFAULT_LIMIT_WAIT_SECONDS = 30
/** Batas bawaan server; yang sebenarnya baru diketahui dari jawabannya. */
const USUAL_MAX_BYTES = 500 * 1024 ** 2
const MAX_NAME = 255

const NOT_ACTIVE = new Set(['done', 'failed', 'cancelled'])
export const isActive = ({ state }: UploadItem) => !NOT_ACTIVE.has(state.step)
/** Buku mungkin sudah telanjur dibuat selagi server memproses, jadi saat itu tidak bisa batal. */
export const canCancel = (item: UploadItem) => isActive(item) && item.state.step !== 'processing'
export const canRetry = ({ state }: UploadItem) =>
  state.step === 'cancelled' || (state.step === 'failed' && state.retryable)

/**
 * Antrean unggah: sampul satu per satu, kirim tiga sekaligus, lalu diproses server satu per satu
 * (server juga mengerjakannya begitu). Tidak bergantung pada React, supaya tetap berjalan saat admin
 * membuka halaman lain.
 */
export class UploadQueue {
  private readonly deps: UploadDeps
  private readonly jobs = new Map<number, Job>()
  private readonly listeners = new Set<() => void>()
  private readonly wakers = new Set<() => void>()
  private readonly preparing = new Slots(1)
  private readonly uploading = new Slots(PARALLEL_UPLOADS)
  private readonly processing = new Slots(1)
  private snapshot: UploadSnapshot = { items: [], hold: null }
  private signedOut = false
  /** Bertambah setiap kali admin masuk lagi. */
  private session = 0
  private limitedUntil = 0
  private maxBytes: number | null = null
  private lastId = 0

  constructor(deps: UploadDeps) {
    this.deps = deps
    window.addEventListener('online', this.wake)
    window.addEventListener('offline', this.wake)
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  readonly getSnapshot = () => this.snapshot

  /** Mengembalikan jumlah berkas yang dilewati karena sudah ada di daftar. */
  add(files: readonly File[], isPrivate = false): number {
    let skipped = 0
    const items: UploadItem[] = []
    for (const file of files) {
      const same = [...this.jobs.values()].find((job) => isSameFile(job.file, file))
      if (same) {
        // Belum tampil berarti kembarannya ada di pilihan yang sama ini.
        const listed = this.snapshot.items.find(({ id }) => id === same.id)
        if (listed && (canRetry(listed) || listed.state.step === 'failed')) {
          // Berkas yang lama mungkin sudah tidak bisa dibaca; yang baru dipilih bisa.
          same.file = file
          // Sesi yang sudah dibuat membawa pilihan yang lama.
          if (same.isPrivate !== isPrivate) same.uploadId = undefined
          same.isPrivate = isPrivate
          this.patch(same, { isPrivate })
          this.restart(same)
        } else skipped += 1
        continue
      }
      this.lastId += 1
      const id = this.lastId
      this.jobs.set(id, { id, file, isPrivate, abort: new AbortController() })
      items.push({ id, name: file.name, size: file.size, isPrivate, state: { step: 'waiting' } })
    }
    this.emit({ items: [...this.snapshot.items, ...items] })
    for (const { id } of items) void this.run(this.jobs.get(id)!)
    return skipped
  }

  cancel(id: number): void {
    if (canCancel(this.item(id))) this.jobs.get(id)!.abort.abort()
  }

  cancelAll(): void {
    // Yang terakhir lebih dulu, supaya giliran yang kosong tidak sempat diambil berkas berikutnya.
    for (const { id } of [...this.snapshot.items].reverse()) this.cancel(id)
  }

  retry(id: number): void {
    if (canRetry(this.item(id))) this.restart(this.jobs.get(id)!)
  }

  private restart(job: Job): void {
    job.abort = new AbortController()
    this.set(job, { step: 'waiting' })
    void this.run(job)
  }

  retryFailed(): void {
    for (const item of this.snapshot.items) {
      if (item.state.step === 'failed') this.retry(item.id)
    }
  }

  remove(id: number): void {
    const item = this.item(id)
    if (isActive(item)) return
    this.jobs.delete(id)
    this.emit({ items: this.snapshot.items.filter((other) => other !== item) })
    if (item.coverUrl) URL.revokeObjectURL(item.coverUrl)
  }

  clearFinished(): void {
    for (const { id } of this.snapshot.items) this.remove(id)
  }

  /** Admin yang sama sudah masuk lagi. */
  resume(): void {
    this.signedOut = false
    this.session += 1
    this.wake()
  }

  dispose(): void {
    window.removeEventListener('online', this.wake)
    window.removeEventListener('offline', this.wake)
    this.listeners.clear()
    for (const { abort } of this.jobs.values()) abort.abort()
    for (const { coverUrl } of this.snapshot.items) if (coverUrl) URL.revokeObjectURL(coverUrl)
  }

  private item(id: number): UploadItem {
    return this.snapshot.items.find((item) => item.id === id)!
  }

  private async run(job: Job): Promise<void> {
    const { signal } = job.abort
    try {
      if (!job.firstPage) {
        job.firstPage = await this.preparing.use(signal, () => this.prepare(job))
        const { cover } = job.firstPage
        this.patch(job, { coverUrl: cover && URL.createObjectURL(cover) })
      }
      const { book, status, cover_status, info_source } = await this.deliver(job)
      const duplicate = status === 'skipped_duplicate'
      this.set(job, {
        step: 'done',
        book,
        duplicate,
        withoutCover: cover_status !== 'ok',
        infoSource: info_source,
      })
      if (!duplicate) this.deps.onCreated()
    } catch (error) {
      const reason: unknown = signal.aborted ? signal.reason : error
      if (signal.aborted && !(reason instanceof UploadError))
        return this.set(job, { step: 'cancelled' })
      const { message, retryable } = explain(reason)
      this.patch(job, { hasFailed: true, state: { step: 'failed', message, retryable } })
    }
  }

  private async prepare(job: Job): Promise<FirstPage> {
    const { file, abort } = job
    const attempt = <T>(work: () => Promise<T>) =>
      this.persist(job, () => {
        this.set(job, { step: 'preparing' })
        return work()
      })
    if (!isPdfName(file)) throw new UploadError('Bukan PDF. Hanya PDF yang bisa diunggah.', 'permanent')
    if (file.size === 0) throw new UploadError('Berkas ini kosong.', 'permanent')
    if (this.maxBytes !== null && file.size > this.maxBytes) throw tooLargeError(this.maxBytes)
    // Ditolak sekarang, bukan setelah sampulnya dibuat dan gilirannya tiba.
    if (this.maxBytes === null && file.size > USUAL_MAX_BYTES)
      await attempt(() => this.deps.createUpload(describe(job), abort.signal))
    try {
      return await attempt(() => this.deps.readFirstPage(file, abort.signal))
    } catch (error) {
      if (error instanceof UploadError && error.temporary) return { cover: null, text: '' }
      throw error
    }
  }

  private async deliver(job: Job): Promise<Result> {
    const { signal } = job.abort
    for (let restarted = false; ; restarted = true) {
      this.set(job, { step: job.uploadId ? 'uploaded' : 'waiting' })
      job.uploadId ??= await this.uploading.use(signal, () => this.persist(job, () => this.upload(job)))
      this.set(job, { step: 'uploaded' })
      try {
        return await this.processing.use(signal, () => this.persist(job, () => this.complete(job)))
      } catch (error) {
        const status = error instanceof ApiError ? error.status : 0
        // Sesinya sudah terpakai atau PDF-nya tidak ada di penyimpanan. Mulai dari awal aman: bila
        // bukunya ternyata sudah tersimpan, server menjawab "sudah ada".
        if (status >= 400 && status < 500) job.uploadId = undefined
        if (restarted || (status !== 404 && status !== 409)) throw error
      }
    }
  }

  /** Setiap percobaan memakai sesi baru, karena URL-nya hanya berlaku 15 menit. */
  private async upload(job: Job): Promise<string> {
    const { file, firstPage, abort } = job
    const cover = firstPage?.cover
    this.set(job, { step: 'uploading', loaded: 0 })
    const session = await this.deps.createUpload(
      { ...describe(job), ...(cover && { cover: { size_bytes: cover.size } }) },
      abort.signal,
    )
    if (cover && session.cover) {
      const target = session.cover
      const send = () => this.deps.put(target, cover, abort.signal)
      await send()
        .catch(() => {
          abort.signal.throwIfAborted()
          return send()
        })
        // Tanpa sampul pun bukunya tetap tersimpan.
        .catch(() => abort.signal.throwIfAborted())
    }
    try {
      await this.deps.put(session.pdf, file, abort.signal, (loaded) =>
        this.set(job, { step: 'uploading', loaded }),
      )
    } catch (error) {
      abort.signal.throwIfAborted()
      // Browser melaporkan berkas yang berubah atau terhapus sebagai kegagalan jaringan.
      await file.slice(0, 1).arrayBuffer().catch(() => {
        throw unreadableError()
      })
      throw error
    }
    return session.upload_id
  }

  private async complete(job: Job): Promise<Result> {
    this.set(job, { step: 'processing' })
    try {
      return await this.deps.completeUpload(job.uploadId!, { first_page_text: job.firstPage?.text ?? '' })
    } catch (error) {
      this.set(job, { step: 'uploaded' })
      throw error
    }
  }

  /** Menunggu koneksi, sesi, dan batas permintaan; mengulang kegagalan sementara. */
  private async persist<T>(job: Job, work: () => Promise<T>): Promise<T> {
    const { signal } = job.abort
    for (let failures = 0; ; ) {
      await this.ready(signal)
      const { session } = this
      try {
        return await work()
      } catch (error) {
        signal.throwIfAborted()
        const limit = maxBytesOf(error)
        if (limit !== null) this.maxBytes = limit
        if (error instanceof ApiError && error.status === 429) {
          const seconds = error.retryAfterSeconds ?? DEFAULT_LIMIT_WAIT_SECONDS
          this.limitedUntil = Math.max(this.limitedUntil, Date.now() + seconds * 1000)
        } else if (isSignedOut(error)) {
          // Jawaban untuk sesi sebelumnya tidak berlaku lagi bila adminnya sudah masuk lagi.
          if (session === this.session) this.signedOut = true
        } else if (error instanceof ApiError && error.code === 'forbidden') {
          this.stopAll()
          throw notAllowedError()
        } else if (isTemporary(error) && failures < RETRY_DELAYS_MS.length) {
          this.set(job, {
            step: 'retrying',
            loaded: job.uploadId ? job.file.size : 0,
            disconnected: isDisconnected(error),
          })
          await this.sleep(signal, RETRY_DELAYS_MS[failures]!)
          failures += 1
        } else throw error
      }
    }
  }

  /** Setiap permintaan berikutnya akan ditolak juga. */
  private stopAll(): void {
    for (const item of this.snapshot.items) {
      if (isActive(item)) this.jobs.get(item.id)!.abort.abort(notAllowedError())
    }
    this.deps.onForbidden()
  }

  private async ready(signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted()
      // Ditanyakan tepat sebelum setiap permintaan: berkasnya tidak boleh masuk lewat akun lain.
      if (!this.deps.isCurrentUser()) this.signedOut = true
      const hold = this.hold()
      this.emit({ hold })
      if (!hold) return
      await this.sleep(signal, hold.reason === 'limit' ? hold.until - Date.now() : undefined)
    }
  }

  private hold(): Hold | null {
    if (this.signedOut) return { reason: 'session' }
    if (!navigator.onLine) return { reason: 'offline' }
    if (this.limitedUntil > Date.now()) return { reason: 'limit', until: this.limitedUntil }
    return null
  }

  /** Sampai waktunya habis, atau keadaan (koneksi, sesi) berubah. */
  private sleep(signal: AbortSignal, ms?: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = ms === undefined ? undefined : setTimeout(() => finish(resolve), ms)
      const wake = () => finish(resolve)
      const abort = () => finish(() => reject(signal.reason as Error))
      const finish = (settle: () => void) => {
        clearTimeout(timer)
        this.wakers.delete(wake)
        signal.removeEventListener('abort', abort)
        settle()
      }
      this.wakers.add(wake)
      signal.addEventListener('abort', abort)
    })
  }

  private readonly wake = () => {
    this.emit({ hold: this.hold() })
    for (const waker of [...this.wakers]) waker()
  }

  private set(job: Job, state: UploadState): void {
    this.patch(job, { state })
  }

  private patch(job: Job, change: Partial<UploadItem>): void {
    this.emit({
      items: this.snapshot.items.map((item) => (item.id === job.id ? { ...item, ...change } : item)),
    })
  }

  private emit(change: Partial<UploadSnapshot>): void {
    const next = { ...this.snapshot, ...change }
    if (!next.items.some(isActive)) next.hold = null
    this.snapshot = next
    this.listeners.forEach((listener) => listener())
  }
}

const isSameFile = (a: File, b: File) =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified

/** Pemilih berkas di ponsel kadang memberi nama tanpa ekstensi. */
const isPdfName = ({ name, type }: File) => /\.pdf$/i.test(name) || type === 'application/pdf'

function describe({ file: { name, size }, isPrivate }: Job) {
  const stem = name.replace(/\.pdf$/i, '') || 'Tanpa judul'
  return { filename: `${stem.slice(0, MAX_NAME - 4)}.pdf`, size_bytes: size, is_private: isPrivate }
}

/** Pesan untuk user, dan apakah mencoba lagi ada gunanya. */
function explain(error: unknown): Pick<UploadError, 'message' | 'retryable'> {
  if (error instanceof UploadError) return error
  if (!(error instanceof ApiError)) return { message: errorMessage(error), retryable: true }
  const maxBytes = maxBytesOf(error)
  if (maxBytes !== null) return tooLargeError(maxBytes)
  switch (error.code) {
    case 'password_protected':
      return passwordError()
    case 'invalid_pdf':
      return invalidError()
    case 'duplicate_hidden':
      return new UploadError(error.message, 'permanent')
    case 'pdf_too_complex':
      return new UploadError('Halaman atau isinya terlalu banyak untuk diproses server.', 'permanent')
  }
  return { message: error.message, retryable: true }
}

/** Batas ukuran, bila server menolak karena itu. */
function maxBytesOf(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.code !== 'payload_too_large') return null
  const bytes = error.details?.max_bytes
  return typeof bytes === 'number' ? bytes : null
}

const isSignedOut = (error: unknown) =>
  error instanceof ApiError && (error.code === 'unauthorized' || error.code === 'session_changed')

const isDisconnected = (error: unknown) =>
  error instanceof UploadError
    ? error.disconnected
    : error instanceof ApiError && error.status === 0

const isTemporary = (error: unknown) =>
  error instanceof UploadError
    ? error.temporary
    : error instanceof ApiError &&
      (error.status === 0 || error.status >= 500 || error.code === 'upload_incomplete')
