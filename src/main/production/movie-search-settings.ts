import type {Store} from '../core/store';
import {selectMovieSearchUrl} from '../../shared/movies';
import type {ProductionSettings} from '../../shared/production-types';

export interface MovieSearchSettingsPort {
  get(): string;
  set(value: string): void | Promise<void>;
}

export async function productionMovieSearchSettings(store: Pick<Store,'get'|'put'>, legacyUrl: string | undefined, owner?: MovieSearchSettingsPort): Promise<MovieSearchSettingsPort> {
  let localUrl = store.get<string>('movie-search-settings', 'url');
  const selectedOwner = owner || {
    get: () => localUrl || '',
    set: (value: string) => {store.put('movie-search-settings', 'url', value); localUrl = value;},
  };
  const migrated = selectMovieSearchUrl(selectedOwner.get(), legacyUrl);
  if (migrated !== selectedOwner.get()) await selectedOwner.set(migrated);
  return selectedOwner;
}

export function productionSettingsForStorage(settings: ProductionSettings): Omit<ProductionSettings, 'movieSearchUrl'> {
  const {movieSearchUrl: _projection, imageCredentialScopes: _scopes, ...stored} = settings;
  return stored;
}
