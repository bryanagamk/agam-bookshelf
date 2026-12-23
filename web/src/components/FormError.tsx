/** Kegagalan seluruh formulir; masalah satu isian ditulis di isiannya. */
export function FormError({ children }: { children: string | false }) {
  return (
    <p role="alert" className="text-sm text-destructive empty:hidden">
      {children}
    </p>
  )
}
