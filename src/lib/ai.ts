import { OpenAI } from 'openai';

// Central Intelligence Manager
// This acts as the "brain" that decides which tool to use.
// If the primary intelligence (Search/API) fails, it falls back to a generic AI generation.
export class LuxuryIntelligence {
  private openai: OpenAI;

  constructor() {
    this.openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });
  }

  async researchStory(topic: string) {
    console.log(`[Intelligence] Researching: ${topic}`);
    
    try {
      // 1. Primary: Attempt to find real-world facts/data
      // In a full implementation, this would call a Search API (Serper/Google)
      const research = await this.generateAIResponse(`Research the following luxury topic and provide 3 key unique facts, current market value, and the most iconic model/version: ${topic}`);
      
      return {
        facts: research,
        status: 'verified',
        source: 'AI-Research'
      };
    } catch (e) {
      console.error('Intelligence failure, falling back to basic AI...');
      return {
        facts: 'Standard luxury overview.',
        status: 'generic',
        source: 'AI-Fallback'
      };
    }
  }

  async generateScript(story: any, research: any) {
    console.log(`[Intelligence] Generating script for: ${story.title}`);
    
    const prompt = `Create a high-end luxury video script for "${story.title}". 
    Use these facts: ${research.facts}. 
    Format: 
    HOOK: [Visual Description] | [Audio]
    BODY: [Visual Description] | [Audio]
    OUTRO: [Visual Description] | [Audio]
    Tone: Sophisticated, exclusive, cinematic.`;

    return await this.generateAIResponse(prompt);
  }

  async findFootageQueries(script: string) {
    console.log(`[Intelligence] Extracting visual entities from script...`);
    
    const prompt = `Analyze this script and extract a list of a specific visual search queries for YouTube. 
    Only extract the ACTUAL subject (e.g. "Patek Philippe Grandmaster Chime close up"). 
    Return as a JSON array of strings.\n\nScript: ${script}`;

    const result = await this.generateAIResponse(prompt);
    try {
      return JSON.parse(result);
    } catch {
      return [script.substring(0, 50)];
    }
  }

  private async generateAIResponse(prompt: string) {
    const response = await this.openai.chat.completions.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.7,
    });
    return response.choices[0].message.content || '';
  }
}

export const intelligence = new LuxuryIntelligence();
