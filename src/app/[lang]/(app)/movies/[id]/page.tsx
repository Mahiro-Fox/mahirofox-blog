import { notFound } from 'next/navigation';
import { getPublicMovie } from '@/actions/admin/movie-actions';
import { getDictionary } from '@/i18n/dictionary';
import { MovieDetailClient } from './movie-detail-client';

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ id: string; lang: string }>;
}) => {
  const { id, lang } = await params;
  const [result, moviesDictionary] = await Promise.all([
    getPublicMovie(id),
    getDictionary(lang, 'movies'),
  ]);
  const movie = result.success ? result.data : null;

  return {
    title: movie
      ? (moviesDictionary['movies.movie_detail_title'] as string).replace(
          '{{title}}',
          movie.title
        )
      : (moviesDictionary['movies.movie_not_found'] as string),
    description:
      movie?.summary || (moviesDictionary['movies.page_description'] as string),
  };
};

export default async function MoviePlayPage({
  params,
}: {
  params: Promise<{ id: string; lang: string }>;
}) {
  const { id } = await params;
  // getPublicMovie 内部有 React.cache，与 generateMetadata 共用同一次请求
  const result = await getPublicMovie(id);
  const movie = result.success ? result.data : null;

  if (!movie) {
    notFound();
  }

  return <MovieDetailClient movie={movie} />;
}
