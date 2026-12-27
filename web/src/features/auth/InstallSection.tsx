import { Button } from '@/components/ui/button'
import { useInstallPrompt } from '@/pwa/install'
import { isIos, isStandalone } from '@/pwa/standalone'
import { Section } from './ProfileSection'

const IOS_STEPS = [
  'Buka alamat ini di Safari, lalu ketuk Bagikan. Bila tidak terlihat, ketuk ••• dulu.',
  'Pilih “Tambah ke Layar Utama”.',
  'Ketuk “Tambah”, lalu buka Bookshelf dari layar utama. Anda mungkin perlu masuk sekali lagi.',
]

/** Tidak tampil bila sudah terpasang, atau bila browser ini tidak bisa memasangnya. */
export function InstallSection() {
  const install = useInstallPrompt()
  if (isStandalone() || (!install && !isIos())) return null
  return (
    <Section
      id="pasang"
      title="Pasang di layar utama"
      description={
        install
          ? 'Dibuka seperti aplikasi lain, juga tanpa internet untuk buku yang Anda simpan.'
          : 'Dibuka seperti aplikasi lain, juga tanpa internet untuk buku yang Anda simpan. Simpan buku offline dari sana: Safari biasa bisa menghapusnya bila lama tidak dibuka.'
      }
    >
      {install ? (
        <Button
          variant="secondary"
          className="justify-self-start rounded-full"
          onClick={() => void install()}
        >
          Pasang aplikasi
        </Button>
      ) : (
        <ol className="grid max-w-md gap-3">
          {IOS_STEPS.map((step, index) => (
            <li key={step} className="flex gap-3">
              <span
                aria-hidden
                className="grid size-6 shrink-0 place-items-center rounded-full bg-primary-soft text-sm font-semibold text-primary-soft-foreground"
              >
                {index + 1}
              </span>
              {step}
            </li>
          ))}
        </ol>
      )}
    </Section>
  )
}
