import type { ReactNode } from 'react'

export function Section(props: { id: string; title: string; description: string; children: ReactNode }) {
  return (
    <section
      id={props.id}
      aria-labelledby={`${props.id}-judul`}
      className="grid scroll-mt-16 gap-x-12 gap-y-5 py-8 md:scroll-mt-0 lg:grid-cols-[17rem_minmax(0,1fr)]"
    >
      <div>
        <h2 id={`${props.id}-judul`} className="font-semibold">
          {props.title}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{props.description}</p>
      </div>
      {props.children}
    </section>
  )
}
