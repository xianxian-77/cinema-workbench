import {createContext,useContext} from 'react';

export const PageVisibility=createContext(true);
export const usePageVisibility=()=>useContext(PageVisibility);
