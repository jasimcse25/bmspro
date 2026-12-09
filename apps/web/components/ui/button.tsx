import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:pointer-events-none disabled:opacity-50",
  {
    defaultVariants: { size: "default", variant: "default" },
    variants: {
      size: {
        default: "h-10 px-4 py-2",
        icon: "h-10 w-10",
        lg: "h-11 rounded-md px-8",
        sm: "h-9 rounded-md px-3",
      },
      variant: {
        default: "bg-sky-500 text-white hover:bg-sky-600",
        destructive: "bg-red-600 text-white hover:bg-red-700",
        ghost: "hover:bg-slate-800 hover:text-slate-100",
        outline: "border border-slate-700 bg-transparent hover:bg-slate-800",
        secondary: "bg-slate-800 text-slate-100 hover:bg-slate-700",
      },
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  href?: string;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, href, size, variant, ...props }, ref) => {
    if (href) {
      const { type: _type, ...rest } = props as ButtonProps & { type?: unknown };
      void _type;
      return (
        <a className={cn(buttonVariants({ size, variant }), className)} href={href} {...(rest as React.AnchorHTMLAttributes<HTMLAnchorElement>)} />
      );
    }
    return <button className={cn(buttonVariants({ size, variant }), className)} ref={ref} {...props} />;
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
