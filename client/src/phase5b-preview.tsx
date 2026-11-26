import React from 'react';
import {createRoot} from 'react-dom/client';
import './index.css';
import QuestionReview from './features/question-intelligence/QuestionReview';
import ApprovedPractice from './features/question-intelligence/ApprovedPractice';
import catalog from '../../server/src/services/questionIntelligence/preview.json';
import {api} from './utils/api';
api.get=async()=>({...catalog,levels:['Remember','Understand','Apply','Analyze','Evaluate','Create'],items:catalog.items.map(i=>({...i,version:0,state:'PENDING_REVIEW'}))}) as never;
createRoot(document.getElementById('root')!).render(<main className='mx-auto max-w-3xl p-4'><h1>Fictional review preview</h1><QuestionReview/><ApprovedPractice slug='fictional'/></main>);
