import { OpenAI } from 'openai';

export class LuxuryIntelligence {
  private getClient() {
    // Lazy-load the client to prevent build-time crashes when env vars are missing
    return new OpenAI({
      apiKey: process.env.OPENAI_API_KEY || 'placeholder-key',
    });
  }

  async researchStory(topic: string) {
    console.log(`[Intelligence] Researching: ${topic}`);
    try {
      const response = await this.generateAIResponse(`Research the following luxury topic and provide 3 key unique facts, current market value, and the most iconic model/version: ${topic}`);
      return {
        facts: response,
        status: 'verified',
        source: 'AI-Research'
      };
    } catch (e) {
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
    const openai = this.getClient();
    const response = await openai.chat.completions.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.7,
    });
    return response.choices[0].message.content || '';
  }
}

export const intelligence = new LuxuryIntelligence();
