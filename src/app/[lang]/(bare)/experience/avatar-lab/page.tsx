import { AvatarLab } from '@/app/[lang]/(bare)/experience/avatar-lab/avatar-lab';

export const metadata = {
  title: 'Animator 运行时调试台',
  robots: { index: false, follow: false },
};

export default function AvatarLabPage() {
  return <AvatarLab />;
}
