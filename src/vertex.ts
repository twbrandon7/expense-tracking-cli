import { GoogleGenAI } from '@google/genai';

export const vertexModel = 'gemini-3.8-flash';

export function createVertexClient(): GoogleGenAI {
  const project = process.env.GOOGLE_CLOUD_PROJECT?.trim();
  if (!project) {
    throw new Error('Set GOOGLE_CLOUD_PROJECT to your Google Cloud project ID.');
  }

  return new GoogleGenAI({ vertexai: true, project, location: 'global' });
}
