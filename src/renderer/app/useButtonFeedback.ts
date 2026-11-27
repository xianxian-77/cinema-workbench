import {useEffect} from 'react';
import {installButtonFeedback} from './button-feedback';

export function useButtonFeedback() {
  useEffect(installButtonFeedback, []);
}
