import { getDictionary } from '@/i18n/dictionary';

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string }>;
}) => {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'experience/passage');
  return {
    title: dict['passage.title'],
    description: dict['passage.description'],
    keywords: dict['passage.keywords'],
  };
};

export default function PassageLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
