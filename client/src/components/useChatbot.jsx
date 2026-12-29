import { chatbotService } from "./chatbotService";

// Thin hook around chatbotService. initChatbot returns { reply } or { error }
// and leaves state updates to the caller, so a cancelled effect (React
// StrictMode) can ignore a stale result.
export const useChatbot = (setResponse) => {
	const initChatbot = async (round) => {
		try {
			return { reply: await chatbotService.init(round) };
		} catch (error) {
			console.error("Failed to start the interview:", error);
			return { error };
		}
	};

	const switchRound = async (round) => {
		const reply = await chatbotService.switchRound(round);
		setResponse(reply);
		return reply;
	};

	const sendMessage = async (message, options) => {
		console.log("Sending message: ", message);
		const reply = await chatbotService.sendMessage(message, options);
		setResponse(reply);
		return reply;
	};

	return {
		initChatbot,
		switchRound,
		sendMessage,
	};
};
