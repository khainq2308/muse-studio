import { cva, type VariantProps } from "class-variance-authority";

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-[color,background-color,border-color,transform,box-shadow] duration-(--duration-fast) focus-ring active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-sm hover:bg-[color-mix(in_srgb,var(--primary)_94%,var(--background))] active:bg-[color-mix(in_srgb,var(--primary)_86%,var(--background))]",
        destructive:
          "bg-destructive text-destructive-foreground shadow-sm hover:bg-[color-mix(in_srgb,var(--destructive)_94%,var(--background))] active:bg-[color-mix(in_srgb,var(--destructive)_84%,var(--background))]",
        outline:
          "border border-border bg-background hover:bg-accent hover:text-accent-foreground active:bg-[color-mix(in_srgb,var(--accent)_85%,var(--foreground))]",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-accent active:bg-[color-mix(in_srgb,var(--accent)_85%,var(--foreground))]",
        ghost:
          "hover:bg-accent hover:text-accent-foreground active:bg-[color-mix(in_srgb,var(--accent)_85%,var(--foreground))]",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-10 px-4 py-2",
        sm: "h-9 rounded-md px-3",
        lg: "h-11 rounded-md px-8",
        icon: "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export type ButtonVariantProps = VariantProps<typeof buttonVariants>;
