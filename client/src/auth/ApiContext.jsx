import { createContext, useContext } from 'react';
import { legacyApi } from '../api.js';

export const ApiContext = createContext(legacyApi);
export const WorkspacePausedContext = createContext(false);
export const useApi = () => useContext(ApiContext);
