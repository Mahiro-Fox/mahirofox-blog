import { getDictionary } from '@/i18n/dictionary';

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string }>;
}) => {
  const { lang } = await params;
  const dictionary = await getDictionary(lang, 'experience/sonic');
  return {
    title: dictionary['sonic.title'],
    description: dictionary['sonic.description'],
    keywords: dictionary['sonic.keywords'],
  };
};

export default function SonicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
