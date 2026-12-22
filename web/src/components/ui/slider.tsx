import * as React from "react"
import { cn } from "@/lib/utils"
import { Slider as SliderPrimitive } from "radix-ui"

/** Satu nilai. `thumb` untuk label aksesibilitas dan isi yang ikut bergerak (mis. gelembung). */
function Slider({
  className,
  thumb,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> & {
  thumb: React.ComponentProps<typeof SliderPrimitive.Thumb>
}) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn(
        "relative flex h-11 w-full cursor-pointer touch-none items-center select-none data-[disabled]:opacity-50",
        className
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className="relative h-1 w-full grow overflow-hidden rounded-full bg-track"
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className="absolute h-full bg-primary"
        />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        data-slot="slider-thumb"
        {...thumb}
        className={cn(
          "relative block size-5 shrink-0 rounded-full bg-primary shadow-sm",
          thumb.className
        )}
      />
    </SliderPrimitive.Root>
  )
}

export { Slider }
