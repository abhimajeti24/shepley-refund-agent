import { Said } from "./said";

export default function AnswersLayout({ children }: LayoutProps<"/answers">) {
  return <Said>{children}</Said>;
}
